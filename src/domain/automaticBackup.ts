export type AutomaticBackupState = 'disabled' | 'idle' | 'running' | 'degraded';
export type AutomaticBackupAttemptResult = 'success' | 'failed' | 'success_with_warning';

export interface AutomaticBackupAttempt {
  at: string;
  result: AutomaticBackupAttemptResult;
  code?: string;
  sanitizedMessage?: string;
}

export interface AutomaticBackupSuccess {
  at: string;
  fileName: string;
  bytes: number;
}

export interface AutomaticBackupStatus {
  enabled: boolean;
  format: 'portable-v5' | 'portable-v6' | 'portable-v7' | 'portable-v8' | 'portable-v9' | 'portable-v10' | 'portable-v11';
  intervalHours: number;
  retentionCount: number;
  state: AutomaticBackupState;
  lastAttempt: AutomaticBackupAttempt | null;
  lastSuccess: AutomaticBackupSuccess | null;
  nextAttemptAt: string | null;
}
