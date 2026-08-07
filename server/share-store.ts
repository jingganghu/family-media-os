import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

interface StoredShare {
  token: string;
  photoId: string;
  passcodeHash: string;
  salt: string;
  createdAt: string;
  expiresAt: string;
  failedAttempts: number;
  blockedUntil?: string;
}

interface ShareData {
  version: number;
  secret: string;
  shares: StoredShare[];
}

const derivePasscode = (passcode: string, salt: string): Promise<Buffer> => new Promise((resolve, reject) => {
  scrypt(passcode, salt, 32, { N: 8_192, r: 8, p: 1, maxmem: 16 * 1024 * 1024 }, (error, key) => {
    if (error) reject(error);
    else resolve(key);
  });
});

export class ShareStore {
  private data: ShareData = { version: 1, secret: randomBytes(32).toString('base64url'), shares: [] };
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly shareFile: string) {}

  async init(): Promise<void> {
    await mkdir(path.dirname(this.shareFile), { recursive: true });
    try {
      this.data = JSON.parse(await readFile(this.shareFile, 'utf8')) as ShareData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await this.persist();
    }
    await this.removeExpired();
  }

  async create(photoId: string, lifetimeHours: number): Promise<{ token: string; passcode: string; expiresAt: string }> {
    const passcode = String(randomInt(0, 10_000)).padStart(4, '0');
    const salt = randomBytes(16).toString('base64');
    const expiresAt = new Date(Date.now() + lifetimeHours * 60 * 60 * 1000).toISOString();
    const share: StoredShare = {
      token: randomBytes(18).toString('base64url'),
      photoId,
      passcodeHash: (await derivePasscode(passcode, salt)).toString('base64'),
      salt,
      createdAt: new Date().toISOString(),
      expiresAt,
      failedAttempts: 0,
    };
    this.data.shares.push(share);
    await this.persist();
    return { token: share.token, passcode, expiresAt };
  }

  get(token: string): StoredShare | undefined {
    const share = this.data.shares.find((candidate) => candidate.token === token);
    if (!share || Date.parse(share.expiresAt) <= Date.now()) return undefined;
    return share;
  }

  async unlock(token: string, passcode: string): Promise<{ accessToken?: string; retryAfter?: number }> {
    const share = this.get(token);
    if (!share) return {};
    const now = Date.now();
    const blockedUntil = share.blockedUntil ? Date.parse(share.blockedUntil) : 0;
    if (blockedUntil > now) return { retryAfter: Math.ceil((blockedUntil - now) / 1000) };

    const actual = await derivePasscode(passcode, share.salt);
    const expected = Buffer.from(share.passcodeHash, 'base64');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      share.failedAttempts += 1;
      if (share.failedAttempts >= 5) {
        share.failedAttempts = 0;
        share.blockedUntil = new Date(now + 15 * 60 * 1000).toISOString();
      }
      await this.persist();
      return {};
    }

    share.failedAttempts = 0;
    delete share.blockedUntil;
    await this.persist();
    return { accessToken: this.createAccessToken(share) };
  }

  authenticate(token: string, accessToken?: string): boolean {
    const share = this.get(token);
    if (!share || !accessToken) return false;
    const [expiresAt, signature] = accessToken.split('.');
    if (!expiresAt || !signature || Number(expiresAt) <= Date.now()) return false;
    const expected = createHmac('sha256', this.data.secret).update(`${token}.${expiresAt}`).digest('base64url');
    const actualBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
  }

  cookieName(token: string): string {
    return `family_share_${token}`;
  }

  private createAccessToken(share: StoredShare): string {
    const expiresAt = Math.min(Date.parse(share.expiresAt), Date.now() + 12 * 60 * 60 * 1000);
    const signature = createHmac('sha256', this.data.secret).update(`${share.token}.${expiresAt}`).digest('base64url');
    return `${expiresAt}.${signature}`;
  }

  private async removeExpired(): Promise<void> {
    const active = this.data.shares.filter((share) => Date.parse(share.expiresAt) > Date.now());
    if (active.length === this.data.shares.length) return;
    this.data.shares = active;
    await this.persist();
  }

  private persist(): Promise<void> {
    const task = this.writeQueue.then(async () => {
      const temporaryFile = `${this.shareFile}.${randomBytes(8).toString('hex')}.tmp`;
      await writeFile(temporaryFile, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryFile, this.shareFile);
    });
    this.writeQueue = task.then(() => undefined, () => undefined);
    return task;
  }
}
