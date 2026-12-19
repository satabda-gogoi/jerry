import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  ipcMain,
  nativeImage,
  nativeTheme,
  safeStorage,
  shell,
} from 'electron';

// Mark server embedded before importing so it does not auto-listen twice
process.env.JERRY_EMBEDDED = '1';
process.env.JERRY_PACKAGED = app.isPackaged ? '1' : '0';

// Use a dedicated Jerry profile folder and disable Chromium HTTP disk cache
// so localhost assets never hit corrupted Windows disk_cache (-8) errors.
app.setName('Jerry');
app.setPath('userData', path.join(app.getPath('appData'), 'JerryStudio'));
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-features', 'NetworkServiceSandbox');
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess');

// Ensure single desktop instance so launching Jerry again focuses the existing window
// instead of colliding on port 4310
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      if (mainWindow.webContents.getTitle() === 'Jerry — Starting') {
        void mainWindow.loadURL(
          isDev ? 'http://localhost:5173' : `http://localhost:${activePort}`,
        );
      }
    }
  });
}

const isDev = Boolean(process.env.JERRY_DESKTOP_DEV);
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let serverStop: (() => Promise<void>) | null = null;
let activePort = 4310;

/**
 * Generates a crisp 32x32 PNG icon (warm cream background + OpenAI/Muse pastel dots)
 * using pure Node zlib so Electron Tray & Window icons always work without external assets.
 */
function createJerryPngIcon(): Electron.NativeImage {
  const size = 32;
  const raw = Buffer.alloc((size * 4 + 1) * size);

  const dots = [
    { x: 16, y: 7, r: 3.2, color: [233, 131, 101] }, // Coral
    { x: 24, y: 12, r: 3.0, color: [140, 197, 158] }, // Sage
    { x: 24, y: 21, r: 3.0, color: [158, 140, 226] }, // Lavender
    { x: 16, y: 25, r: 3.2, color: [240, 185, 91] }, // Butter
    { x: 8, y: 21, r: 3.0, color: [140, 197, 158] },
    { x: 8, y: 12, r: 3.0, color: [158, 140, 226] },
    { x: 16, y: 16, r: 3.8, color: [36, 33, 29] }, // Ink center
  ];

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded warm cream badge
      const dx = Math.abs(x - 15.5);
      const dy = Math.abs(y - 15.5);
      const inRoundedBox = dx <= 14.5 && dy <= 14.5 && (dx <= 10 || dy <= 10 || (dx - 10) ** 2 + (dy - 10) ** 2 <= 21);

      if (!inRoundedBox) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      let r = 250;
      let g = 247;
      let b = 242;

      for (const dot of dots) {
        const dist = Math.hypot(x - dot.x, y - dot.y);
        if (dist <= dot.r) {
          r = dot.color[0];
          g = dot.color[1];
          b = dot.color[2];
          break;
        }
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);

  return nativeImage.createFromBuffer(png);
}

async function bootServer(): Promise<number> {
  const appRoot = app.getAppPath();
  const vaultModulePath = path.join(
    appRoot,
    'server',
    'dist',
    'server',
    'secretVault.js',
  );
  if (safeStorage.isEncryptionAvailable()) {
    const vaultMod = (await import(
      `file:///${vaultModulePath.replace(/\\/g, '/')}`
    )) as {
      registerSecretCipher: (cipher: {
        mode: string;
        encrypt: (plaintext: string) => string;
        decrypt: (payload: string) => string;
      }) => void;
    };
    vaultMod.registerSecretCipher({
      mode: 'dpapi',
      encrypt: (plaintext: string) =>
        safeStorage.encryptString(plaintext).toString('base64'),
      decrypt: (payload: string) =>
        safeStorage.decryptString(Buffer.from(payload, 'base64')),
    });
  }

  const serverModulePath = path.join(appRoot, 'server', 'dist', 'server', 'index.js');
  const mod = (await import(
    `file:///${serverModulePath.replace(/\\/g, '/')}`
  )) as {
    startJerryServer: (opts?: {
      port?: number;
      distDir?: string;
      dataDir?: string;
      envPath?: string;
      onOAuthComplete?: (payload: {
        ok: boolean;
        connectorId?: string;
        message: string;
      }) => void;
    }) => Promise<{ port: number; stop: () => Promise<void> }>;
  };

  const dataDir = app.isPackaged
    ? path.join(app.getPath('userData'), 'jerry-data')
    : path.join(process.cwd(), 'data');

  const distDir = path.join(appRoot, 'dist');
  const envPath = app.isPackaged
    ? path.join(app.getPath('userData'), '.env.local')
    : path.join(appRoot, '.env.local');

  const started = await mod.startJerryServer({
    port: Number(process.env.PORT || 4310),
    distDir,
    dataDir,
    envPath,
    onOAuthComplete: (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('jerry:oauth-complete', {
          type: 'jerry-oauth-complete',
          ...payload,
        });
      }
    },
  });
  serverStop = started.stop;
  return started.port;
}

function loadAppIcon(kind: 'window' | 'tray'): Electron.NativeImage {
  const appRoot = app.getAppPath();
  const relCandidates =
    kind === 'tray'
      ? [
          path.join(appRoot, 'dist', 'logos', 'jerry-tray.png'),
          path.join(appRoot, 'public', 'logos', 'jerry-tray.png'),
        ]
      : [
          path.join(appRoot, 'dist', 'logos', 'jerry-icon.png'),
          path.join(appRoot, 'public', 'logos', 'jerry-icon.png'),
          path.join(appRoot, 'build', 'icon.png'),
        ];

  for (const p of relCandidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        return kind === 'tray' ? img.resize({ width: 24, height: 24 }) : img;
      }
    }
  }
  return createJerryPngIcon();
}

function createMainWindow(icon: Electron.NativeImage): void {
  const appRoot = app.getAppPath();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161412' : '#FAF7F2',
    title: 'Jerry — Starting',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const targetUrl = isDev
    ? 'http://localhost:5173'
    : `http://localhost:${activePort}`;

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('WIN_EVENT: did-finish-load title=', mainWindow?.webContents.getTitle());
  });

  mainWindow.webContents.on('page-title-updated', (_e, title) => {
    console.log('WIN_EVENT: page-title-updated =', title);
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('WIN_EVENT: did-fail-load', code, desc, url);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.loadURL(targetUrl);
      }
    }, 600);
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('WIN_EVENT: render-process-gone', details);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.loadURL(targetUrl);
      }
    }, 400);
  });

  app.on('child-process-gone', (_event, details) => {
    console.error('WIN_EVENT: child-process-gone', details.type, details.reason, details.exitCode);
    setTimeout(() => {
      if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.webContents.getTitle() === 'Jerry — Starting'
      ) {
        void mainWindow.loadURL(targetUrl);
      }
    }, 600);
  });

  void mainWindow.loadURL(targetUrl);

  // Watchdog: retry loading if Chromium's NetworkService restarted during first paint
  let retries = 0;
  const loadWatchdog = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      clearInterval(loadWatchdog);
      return;
    }
    if (mainWindow.webContents.getTitle() !== 'Jerry — Starting') {
      clearInterval(loadWatchdog);
      return;
    }
    retries += 1;
    if (retries >= 8) {
      clearInterval(loadWatchdog);
      return;
    }
    void mainWindow.loadURL(targetUrl);
  }, 2000);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (ev) => {
    if (!isQuitting) {
      ev.preventDefault();
      mainWindow?.hide();
    }
  });
}

function createTray(icon: Electron.NativeImage): void {
  tray = new Tray(icon);
  tray.setToolTip('Jerry');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Jerry',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    {
      label: 'Reload UI',
      click: () => {
        mainWindow?.webContents.reloadIgnoringCache();
      },
    },
    {
      label: 'Background Scheduler Active',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Quit Jerry',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

ipcMain.handle('jerry:set-theme', (_event, mode: 'system' | 'light' | 'dark') => {
  if (mode === 'system' || mode === 'light' || mode === 'dark') {
    nativeTheme.themeSource = mode;
  }
  return { ok: true };
});

ipcMain.handle('jerry:open-oauth', async (_event, authUrl: string) => {
  // Open OAuth in the system default browser so existing Notion/Google sessions
  // work seamlessly and comply with Google's external-browser OAuth policy.
  await shell.openExternal(authUrl);
  return { opened: true };
});

if (gotLock) {
  app.whenReady().then(async () => {
    try {
      activePort = await bootServer();
      const windowIcon = loadAppIcon('window');
      const trayIcon = loadAppIcon('tray');
      createMainWindow(windowIcon);
      createTray(trayIcon);
    } catch (err) {
      console.error('Failed to start Jerry Desktop:', err);
      app.quit();
    }
  });
}

app.on('before-quit', async () => {
  isQuitting = true;
  if (serverStop) {
    await serverStop();
    serverStop = null;
  }
});

app.on('window-all-closed', () => {
  // Keep running in tray so background scheduler continues executing
});

app.on('activate', () => {
  mainWindow?.show();
});
