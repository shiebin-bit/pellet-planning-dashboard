export interface DesktopState {
  version: string;
  closeToTray: boolean;
  canManage?: boolean;
  update: {
    status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error' | 'disabled';
    version?: string;
    percent?: number;
    notes?: string;
    message?: string;
  };
}

export interface DesktopBridge {
  getState(): Promise<DesktopState>;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  installUpdate(): Promise<unknown>;
  setCloseToTray(enabled: boolean): Promise<unknown>;
  backupDatabase(): Promise<unknown>;
  openBackupFolder(): Promise<unknown>;
  openLogsFolder(): Promise<unknown>;
  createDesktopShortcut(): Promise<unknown>;
  quitApp(): Promise<unknown>;
  onStateChanged(listener: (state: DesktopState) => void): () => void;
}

declare global {
  interface Window { millplanDesktop?: DesktopBridge }
}
