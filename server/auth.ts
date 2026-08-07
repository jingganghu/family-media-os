import { createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AuthUser } from '../shared/types';

interface StoredUser extends AuthUser {
  passwordHash: string;
  salt: string;
}

interface AuthData {
  version: number;
  sessionSecret: string;
  users: StoredUser[];
}

interface SessionPayload {
  sub: string;
  exp: number;
  version: number;
}

export interface SetupInput {
  username: string;
  password: string;
}

export const SESSION_COOKIE = 'family_session';
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function derivePassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 16_384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

function publicUser(user: StoredUser): AuthUser {
  return { id: user.id, username: user.username };
}

function validateUsername(value: string, label: string): string {
  const username = value.trim();
  if (username.length < 2 || username.length > 32 || !/^[\p{L}\p{N}_.-]+$/u.test(username)) {
    throw new Error(`${label}需为 2-32 位文字、字母、数字、点、下划线或短横线`);
  }
  return username;
}

function validatePassword(value: string, label: string): string {
  if (value.length < 8 || value.length > 128) throw new Error(`${label}需为 8-128 位`);
  return value;
}

export class AuthStore {
  private data: AuthData | undefined;
  private setupInProgress = false;

  constructor(private readonly authFile: string) {}

  async init(): Promise<void> {
    await mkdir(path.dirname(this.authFile), { recursive: true });
    try {
      const storedData = JSON.parse(await readFile(this.authFile, 'utf8')) as AuthData;
      const legacyUsers = storedData.users as (StoredUser & { role?: string })[];
      const selectedUser = legacyUsers.find((user) => user.role === 'admin') ?? legacyUsers[0];
      const needsMigration = legacyUsers.length > 1 || legacyUsers.some((user) => 'role' in user);
      this.data = needsMigration && selectedUser ? {
        ...storedData,
        version: storedData.version + 1,
        users: [{
          id: selectedUser.id,
          username: selectedUser.username,
          passwordHash: selectedUser.passwordHash,
          salt: selectedUser.salt,
        }],
      } : storedData;
      if (needsMigration && selectedUser) await this.persist();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  isConfigured(): boolean {
    return Boolean(this.data?.users.length);
  }

  async setup(input: SetupInput): Promise<{ user: AuthUser; token: string }> {
    if (this.isConfigured() || this.setupInProgress) throw new Error('家庭影像库已经完成或正在进行账号设置');
    this.setupInProgress = true;
    try {
      const username = validateUsername(input.username, '家庭账号');
      const password = validatePassword(input.password, '家庭密码');
      const users = [await this.createUser(username, password)];
      this.data = {
        version: 1,
        sessionSecret: randomBytes(32).toString('base64url'),
        users,
      };
      await this.persist();
      const user = publicUser(users[0]);
      return { user, token: this.createSession(user) };
    } finally {
      this.setupInProgress = false;
    }
  }

  async login(usernameValue: string, password: string): Promise<{ user: AuthUser; token: string } | undefined> {
    if (!this.data) return undefined;
    const username = usernameValue.trim().toLocaleLowerCase();
    const storedUser = this.data.users.find((user) => user.username.toLocaleLowerCase() === username);
    if (!storedUser) {
      await derivePassword(password, randomBytes(16).toString('hex'));
      return undefined;
    }

    const actualHash = await derivePassword(password, storedUser.salt);
    const expectedHash = Buffer.from(storedUser.passwordHash, 'base64');
    if (actualHash.length !== expectedHash.length || !timingSafeEqual(actualHash, expectedHash)) return undefined;
    const user = publicUser(storedUser);
    return { user, token: this.createSession(user) };
  }

  authenticate(token: string | undefined): AuthUser | undefined {
    if (!token || !this.data) return undefined;
    const [encodedPayload, encodedSignature] = token.split('.');
    if (!encodedPayload || !encodedSignature) return undefined;
    const expectedSignature = this.sign(encodedPayload);
    const signature = Buffer.from(encodedSignature);
    const expected = Buffer.from(expectedSignature);
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return undefined;

    try {
      const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as SessionPayload;
      if (payload.exp <= Date.now() || payload.version !== this.data.version) return undefined;
      const user = this.data.users.find((candidate) => candidate.id === payload.sub);
      return user ? publicUser(user) : undefined;
    } catch {
      return undefined;
    }
  }

  private async createUser(username: string, password: string): Promise<StoredUser> {
    const salt = randomBytes(16).toString('base64');
    const passwordHash = (await derivePassword(password, salt)).toString('base64');
    return { id: randomUUID(), username, passwordHash, salt };
  }

  private createSession(user: AuthUser): string {
    if (!this.data) throw new Error('账号系统尚未初始化');
    const payload: SessionPayload = {
      sub: user.id,
      exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
      version: this.data.version,
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${encodedPayload}.${this.sign(encodedPayload)}`;
  }

  private sign(payload: string): string {
    if (!this.data) return '';
    return createHmac('sha256', this.data.sessionSecret).update(payload).digest('base64url');
  }

  private async persist(): Promise<void> {
    if (!this.data) return;
    const temporaryFile = `${this.authFile}.tmp`;
    await writeFile(temporaryFile, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryFile, this.authFile);
  }
}

export function parseCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key === name) return decodeURIComponent(part.slice(separator + 1).trim());
  }
  return undefined;
}
