import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Album as AlbumIcon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  CloudOff,
  HardDrive,
  Home,
  Image,
  LogOut,
  Menu,
  Plus,
  Play,
  Settings,
  ShieldCheck,
  Smartphone,
  UserRound,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type { Album, AuthUser, BackupRecord, HealthSummary, Photo, StorageSettings, UploadResponse } from '../shared/types';
import { AccessQrCard } from './components/AccessQrCard';
import { AlbumManageDialog } from './components/AlbumManageDialog';
import { AuthScreen } from './components/AuthScreen';
import { StorageManager } from './components/StorageManager';
import { NewAlbumDialog } from './components/NewAlbumDialog';
import { PhotoViewer } from './components/PhotoViewer';
import { SharedMediaPage } from './components/SharedMediaPage';
import { UploadDialog } from './components/UploadDialog';
import { api, isDesktopBrowser, type PhotoSortBy, type PhotoSortOrder } from './lib/api';

type View = 'home' | 'albums' | 'backups' | 'settings';

const navItems: { id: View; label: string; icon: typeof Home }[] = [
  { id: 'home', label: '所有照片', icon: Home },
  { id: 'albums', label: '媒体类型', icon: AlbumIcon },
  { id: 'backups', label: '导入项目', icon: Clock3 },
  { id: 'settings', label: '设备设置', icon: Settings },
];

const mobileNavLabels: Record<View, string> = {
  home: '照片',
  albums: '相册',
  backups: '导入',
  settings: '设置',
};

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

function App() {
  const shareToken = window.location.pathname.match(/^\/share\/([^/]+)$/)?.[1];
  return shareToken ? <SharedMediaPage token={shareToken} /> : <FamilyApp />;
}

function FamilyApp() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [view, setView] = useState<View>('home');
  const [albums, setAlbums] = useState<Album[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [storageSettings, setStorageSettings] = useState<StorageSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectionError, setConnectionError] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [newAlbumOpen, setNewAlbumOpen] = useState(false);
  const [albumManageOpen, setAlbumManageOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [activeAlbum, setActiveAlbum] = useState<string>('all');
  const [sortBy, setSortBy] = useState<PhotoSortBy>('uploadedAt');
  const [sortOrder, setSortOrder] = useState<PhotoSortOrder>('desc');
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [viewerPhotoIds, setViewerPhotoIds] = useState<string[]>([]);
  const [toast, setToast] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [healthData, albumData, photoData, backupData, storageData] = await Promise.all([
        api.health(), api.albums(), api.photos(undefined, sortBy, sortOrder), api.backups(), api.storage(),
      ]);
      setHealth(healthData);
      setStorageSettings(storageData);
      setAlbums(albumData);
      setPhotos(photoData);
      setBackups(backupData);
      setConnectionError(false);
    } catch {
      setConnectionError(true);
    } finally {
      setLoading(false);
    }
  }, [sortBy, sortOrder]);

  useEffect(() => {
    void api.authStatus()
      .then((status) => {
        setAuthConfigured(status.configured);
        setCurrentUser(status.user ?? null);
      })
      .finally(() => setAuthChecking(false));
  }, []);
  useEffect(() => {
    const handleExpiredSession = () => {
      setCurrentUser(null);
      setAuthConfigured(true);
      setConnectionError(false);
    };
    window.addEventListener('auth-expired', handleExpiredSession);
    return () => window.removeEventListener('auth-expired', handleExpiredSession);
  }, []);
  useEffect(() => {
    if (currentUser) void loadData();
  }, [currentUser, loadData]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const visiblePhotos = useMemo(
    () => activeAlbum === 'all' ? photos : photos.filter((photo) => photo.albumId === activeAlbum),
    [activeAlbum, photos],
  );
  const selectedAlbum = albums.find((album) => album.id === activeAlbum);
  const viewerPhotos = useMemo(
    () => viewerPhotoIds
      .map((photoId) => photos.find((photo) => photo.id === photoId))
      .filter((photo): photo is Photo => Boolean(photo)),
    [photos, viewerPhotoIds],
  );
  const selectedPhotoIndex = viewerPhotos.findIndex((photo) => photo.id === selectedPhotoId);
  const selectedPhoto = selectedPhotoIndex >= 0 ? viewerPhotos[selectedPhotoIndex] : undefined;

  const openViewer = (photo: Photo, items: Photo[]) => {
    setViewerPhotoIds(items.map((item) => item.id));
    setSelectedPhotoId(photo.id);
  };

  const handleUploadComplete = (result: UploadResponse) => {
    const stored = result.records.filter((record) => record.status === 'stored').length;
    setToast(stored ? `${stored} 项影像已存入家庭影像库` : '这些影像已经备份过了');
    void loadData();
  };

  const navigate = (nextView: View) => {
    setView(nextView);
    setMobileMenuOpen(false);
    setAccountMenuOpen(false);
  };

  const logout = async () => {
    setAccountMenuOpen(false);
    await api.logout();
    setCurrentUser(null);
    setAuthConfigured(true);
    setPhotos([]);
    setAlbums([]);
    setBackups([]);
    setHealth(null);
    setStorageSettings(null);
  };

  if (authChecking) return <div className="auth-loading"><ShieldCheck size={28} />正在检查家庭访问权限...</div>;
  if (!currentUser) {
    return <AuthScreen configured={authConfigured} onAuthenticated={(user) => {
      setCurrentUser(user);
      setAuthConfigured(true);
      setLoading(true);
    }} />;
  }
  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''}`}>
        <div className="brand">
          <span className="brand-mark"><img src="/app-icon.png" alt="" /></span>
          <div><strong>家影</strong><span>家庭影像馆</span></div>
          <button className="icon-button sidebar-close" onClick={() => setMobileMenuOpen(false)} aria-label="关闭菜单"><X size={20} /></button>
        </div>
        <p className="sidebar-section-label">资料库</p>
        <nav className="main-nav" aria-label="主导航">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => navigate(item.id)}>
                <Icon size={19} /><span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <p className="sidebar-section-label album-section-label">我的相册</p>
        <div className="sidebar-albums">
          {albums.map((album) => <button key={album.id} className={view === 'albums' && activeAlbum === album.id ? 'active' : ''} onClick={() => { setActiveAlbum(album.id); navigate('albums'); }}><AlbumIcon size={16} /><span>{album.name}</span><small>{album.photoCount}</small></button>)}
          <button onClick={() => setNewAlbumOpen(true)}><Plus size={16} /><span>新建相册</span></button>
        </div>
        <div className="device-mini">
          <div className={`status-dot ${connectionError ? 'offline' : ''}`} />
          <div><strong>{health?.deviceName ?? '家庭影像库'}</strong><span>{connectionError ? '连接中断' : '局域网在线'}</span></div>
          <Wifi size={17} />
        </div>
      </aside>

      {mobileMenuOpen && <button className="sidebar-scrim" onClick={() => setMobileMenuOpen(false)} aria-label="关闭菜单" />}

      <main className="main-content">
        <header className="topbar">
          <button className="icon-button mobile-menu" onClick={() => setMobileMenuOpen(true)} aria-label="打开菜单"><Menu size={21} /></button>
          <div className="mobile-brand"><span className="brand-mark"><img src="/app-icon.png" alt="" /></span><strong>家影</strong></div>
          <strong className="desktop-toolbar-title">{view === 'home' ? '所有照片' : view === 'albums' ? (selectedAlbum?.name ?? '媒体类型') : view === 'backups' ? '导入项目' : '设备设置'}</strong>
          <div className="topbar-actions">
            <span className={`network-pill ${connectionError ? 'offline' : ''}`}>
              {connectionError ? <CloudOff size={15} /> : <Wifi size={15} />}
              {connectionError ? '未连接' : '家庭 Wi-Fi'}
            </span>
            <button className="primary-button compact" onClick={() => setUploadOpen(true)} disabled={connectionError}>
              <Plus size={18} /> 添加照片与视频
            </button>
            <div className="account-menu-wrap">
              <button className="account-trigger" type="button" onClick={() => setAccountMenuOpen((open) => !open)} aria-expanded={accountMenuOpen} aria-label="打开账号菜单">
                <span className="account-avatar">{currentUser.username.slice(0, 1).toUpperCase()}</span>
                <span className="account-summary"><strong>{currentUser.username}</strong><small>家庭共享账号</small></span>
                <ChevronDown size={15} />
              </button>
              {accountMenuOpen && (
                <div className="account-menu" role="menu">
                  <div className="account-menu-heading"><span className="account-avatar">{currentUser.username.slice(0, 1).toUpperCase()}</span><div><strong>{currentUser.username}</strong><small>家庭共享账号</small></div></div>
                  <button type="button" role="menuitem" onClick={() => void logout()}><UserRound size={17} />重新登录</button>
                  <button className="account-logout" type="button" role="menuitem" onClick={() => void logout()}><LogOut size={17} />退出登录</button>
                </div>
              )}
            </div>
          </div>
        </header>

        {connectionError ? (
          <section className="offline-state">
            <span className="result-icon warning"><CloudOff size={28} /></span>
            <h1>未连接到家庭影像库</h1>
            <p>请确认电脑端服务已启动，并且当前设备接入同一家庭 Wi-Fi。</p>
            <button className="secondary-button" onClick={() => { setLoading(true); void loadData(); }}>重新连接</button>
          </section>
        ) : loading ? (
          <div className="loading-state">正在连接家庭影像库...</div>
        ) : (
          <>
            {view === 'home' && (
              <div className="page-content mac-library-page">
                <section className="mac-library-heading">
                  <div><h1>所有照片</h1><p>{health?.photoCount ?? 0} 项 · {health?.imageCount ?? 0} 张照片 · {health?.videoCount ?? 0} 个视频</p><div className="product-highlights"><span><HardDrive size={13} />原片留在家庭硬盘</span><span><Wifi size={13} />同一 Wi-Fi 随时访问</span><span><ShieldCheck size={13} />账号与提取码保护</span></div></div>
                  <label className="mac-filter"><span>筛选方式：</span><select value={`${sortBy}:${sortOrder}`} onChange={(event) => { const [nextBy, nextOrder] = event.target.value.split(':') as [PhotoSortBy, PhotoSortOrder]; setSortBy(nextBy); setSortOrder(nextOrder); }}><option value="uploadedAt:desc">最近添加</option><option value="uploadedAt:asc">最早添加</option><option value="takenAt:desc">最近拍摄</option><option value="takenAt:asc">最早拍摄</option></select></label>
                </section>
                <PhotoGrid photos={photos} sortBy={sortBy} onSelect={(photo) => openViewer(photo, photos)} onUpload={() => setUploadOpen(true)} />
                <section className="mac-home-utilities">
                  <AccessQrCard />
                  <div className="mac-status-strip"><div><HardDrive size={17} /><span>本地占用</span><strong>{formatBytes(health?.usedBytes ?? 0)}</strong></div><div><AlbumIcon size={17} /><span>家庭相册</span><strong>{albums.length} 个</strong></div><div><ShieldCheck size={17} /><span>存储状态</span><strong>本地硬盘</strong></div></div>
                  <button className="mobile-import-panel" type="button" onClick={() => setUploadOpen(true)}><span><Plus size={25} /></span><strong>导入照片与视频</strong><small>从手机相册选择，原文件保存到家庭硬盘</small></button>
                </section>
              </div>
            )}

            {view === 'albums' && (
              <div className="page-content">
                <PageTitle eyebrow="家庭记忆" title="全部影像" description={`${health?.imageCount ?? 0} 张照片 · ${health?.videoCount ?? 0} 个视频`} />
                <div className="album-toolbar">
                  <div className="album-tabs" role="tablist">
                    <button className={activeAlbum === 'all' ? 'active' : ''} onClick={() => setActiveAlbum('all')}>全部</button>
                    {albums.map((album) => <button key={album.id} className={activeAlbum === album.id ? 'active' : ''} onClick={() => setActiveAlbum(album.id)}>{album.name}<span>{album.photoCount}</span></button>)}
                  </div>
                  <div className="album-actions">
                    <label className="sort-control"><span>排序</span><select value={`${sortBy}:${sortOrder}`} onChange={(event) => {
                      const [nextBy, nextOrder] = event.target.value.split(':') as [PhotoSortBy, PhotoSortOrder];
                      setSortBy(nextBy);
                      setSortOrder(nextOrder);
                    }}>
                      <option value="uploadedAt:desc">最新上传</option>
                      <option value="uploadedAt:asc">最早上传</option>
                      <option value="takenAt:desc">最新拍摄</option>
                      <option value="takenAt:asc">最早拍摄</option>
                    </select>
                    </label>
                    {activeAlbum !== 'all' && <button className="secondary-button compact-action" onClick={() => setAlbumManageOpen(true)}><Settings size={17} /> 管理相册</button>}
                    <button className="secondary-button compact-action" onClick={() => setNewAlbumOpen(true)}><Plus size={17} /> 新建相册</button>
                  </div>
                </div>
                <PhotoGrid photos={visiblePhotos} sortBy={sortBy} onSelect={(photo) => openViewer(photo, visiblePhotos)} onUpload={() => setUploadOpen(true)} />
              </div>
            )}

            {view === 'backups' && (
              <div className="page-content narrow-page">
                <PageTitle eyebrow="备份记录" title="最近活动" description="最近 30 条上传与去重记录" />
                <section className="backup-list">
                  {backups.length === 0 ? (
                    <EmptyState icon={Clock3} title="还没有备份记录" action="开始第一次备份" onAction={() => setUploadOpen(true)} />
                  ) : backups.map((record) => (
                    <div className="backup-item" key={record.id}>
                      <span className={`backup-status ${record.status}`}>
                        {record.status === 'stored' ? <CheckCircle2 size={18} /> : record.status === 'duplicate' ? <ShieldCheck size={18} /> : <CloudOff size={18} />}
                      </span>
                      <div><strong>{record.fileName}</strong><span>{record.status === 'stored' ? '已安全保存' : record.status === 'duplicate' ? '已跳过重复影像' : record.message}</span></div>
                      <time>{formatDate(record.createdAt)}</time><small>{formatBytes(record.size)}</small>
                    </div>
                  ))}
                </section>
              </div>
            )}

            {view === 'settings' && (
              <div className="page-content narrow-page">
                <PageTitle eyebrow="家庭影像库" title="设备与隐私" description="管理局域网连接和本地存储" />
                {storageSettings && <StorageManager settings={storageSettings} onChanged={async () => {
                  const next = await api.storage();
                  setStorageSettings(next);
                }} onMessage={setToast} />}
                <section className="settings-list">
                  <SettingRow icon={Wifi} label="访问范围" value="仅家庭局域网" />
                  <SettingRow icon={Smartphone} label="当前客户端" value={isDesktopBrowser() ? '电脑浏览器' : '手机浏览器'} />
                  <SettingRow icon={Users} label="家庭账号" value={currentUser.username} />
                </section>
                <section className="privacy-note"><ShieldCheck size={23} /><div><strong>影像不经过公网</strong><p>当前服务直接写入家中电脑或硬盘。浏览器只会读取你本次主动选择的照片与视频。</p></div></section>
                <section className="native-note"><CircleHelp size={22} /><div><strong>关于自动备份</strong><p>手机浏览器不能在后台持续扫描相册。后续原生 App 可在系统授权范围内增加后台自动备份。</p></div></section>
                <button className="logout-button" type="button" onClick={() => void logout()}><LogOut size={18} />退出当前账号</button>
              </div>
            )}
          </>
        )}
      </main>

      <nav className="mobile-nav" aria-label="移动端主导航">
        {navItems.map((item) => {
          const Icon = item.icon;
          return <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => navigate(item.id)}><Icon size={20} /><span>{mobileNavLabels[item.id]}</span></button>;
        })}
      </nav>

      {selectedPhoto && (
        <PhotoViewer
          photo={selectedPhoto}
          albumName={albums.find((album) => album.id === selectedPhoto.albumId)?.name ?? '家庭相册'}
          hasPrevious={selectedPhotoIndex > 0}
          hasNext={selectedPhotoIndex < viewerPhotos.length - 1}
          itemPosition={selectedPhotoIndex + 1}
          itemCount={viewerPhotos.length}
          canDelete
          onPrevious={() => selectedPhotoIndex > 0 && setSelectedPhotoId(viewerPhotos[selectedPhotoIndex - 1].id)}
          onNext={() => selectedPhotoIndex < viewerPhotos.length - 1 && setSelectedPhotoId(viewerPhotos[selectedPhotoIndex + 1].id)}
          onClose={() => setSelectedPhotoId(null)}
          onDeleted={(photo) => {
            setSelectedPhotoId(null);
            setToast(`“${photo.originalName}”已删除`);
            void loadData();
          }}
        />
      )}
      {albumManageOpen && selectedAlbum && (
        <AlbumManageDialog
          album={selectedAlbum}
          onClose={() => setAlbumManageOpen(false)}
          onUpdated={(album) => {
            setAlbums((current) => current.map((candidate) => candidate.id === album.id ? album : candidate));
            setAlbumManageOpen(false);
            setToast(`相册已改名为“${album.name}”`);
          }}
          onDeleted={(deletedCount) => {
            setAlbumManageOpen(false);
            setActiveAlbum('all');
            setToast(`相册及其中 ${deletedCount} 项影像已删除`);
            void loadData();
          }}
        />
      )}
      {newAlbumOpen && (
        <NewAlbumDialog
          onClose={() => setNewAlbumOpen(false)}
          onCreated={(album) => {
            setAlbums((current) => [...current, album]);
            setActiveAlbum(album.id);
            setNewAlbumOpen(false);
            setToast(`相册“${album.name}”已创建`);
            void loadData();
          }}
        />
      )}
      {uploadOpen && <UploadDialog albums={albums} onClose={() => setUploadOpen(false)} onComplete={handleUploadComplete} />}
      {toast && <div className="toast" role="status"><CheckCircle2 size={18} />{toast}</div>}
    </div>
  );
}

function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction: () => void }) {
  return <div className="section-header"><h2>{title}</h2>{action && <button onClick={onAction}>{action}<ChevronRight size={16} /></button>}</div>;
}

function PageTitle({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return <header className="page-title"><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{description}</p></header>;
}

function PhotoGrid({ photos, sortBy, onSelect, onUpload }: { photos: Photo[]; sortBy: PhotoSortBy; onSelect: (photo: Photo) => void; onUpload?: () => void }) {
  if (!photos.length) return <EmptyState icon={Image} title="这里还没有家庭影像" action="添加照片与视频" onAction={onUpload} />;
  return (
    <section className="photo-grid">
      {photos.map((photo) => (
        <button key={photo.id} type="button" className="photo-item" onClick={() => onSelect(photo)} aria-label={`查看和管理 ${photo.originalName}`}>
          {(photo.mediaType ?? (photo.mimeType.startsWith('video/') ? 'video' : 'image')) === 'video' ? (
            <>{photo.thumbnailUrl ? <img src={photo.thumbnailUrl} alt="" loading="lazy" /> : <span className="video-placeholder"><Play size={24} /></span>}<i className="video-badge"><Play size={18} fill="currentColor" /></i></>
          ) : <img src={photo.url} alt={photo.originalName} loading="lazy" />}
          <span>{sortBy === 'takenAt' && photo.takenAt ? `拍摄 ${formatDate(photo.takenAt)}` : `上传 ${formatDate(photo.createdAt)}`}</span>
        </button>
      ))}
    </section>
  );
}

function EmptyState({ icon: Icon, title, action, onAction }: { icon: typeof Image; title: string; action?: string; onAction?: () => void }) {
  return <div className="empty-state"><Icon size={30} /><strong>{title}</strong>{action && onAction && <button className="secondary-button" onClick={onAction}><Plus size={17} />{action}</button>}</div>;
}

function SettingRow({ icon: Icon, label, value }: { icon: typeof Image; label: string; value: string }) {
  return <div className="setting-row"><span><Icon size={20} /></span><div><strong>{label}</strong><p>{value}</p></div></div>;
}

export default App;
