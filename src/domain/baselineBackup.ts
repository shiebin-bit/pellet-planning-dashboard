import type { PortableBaselineHistory } from './dailyImport';
import type { PortableWorkspaceBackupV5 } from './productionProgress';
import type { PortableDailyPlanning } from './dailyPlanning';
import type { PortableHandoverData } from './handover';

export interface PortableWorkspaceBackupV6 extends Omit<PortableWorkspaceBackupV5, 'schemaVersion'> {
  schemaVersion: 6;
  baselineHistory: PortableBaselineHistory;
}

export interface PortableWorkspaceBackupV7 extends Omit<PortableWorkspaceBackupV6,'schemaVersion'> {
  schemaVersion:7;
  dailyPlanning:PortableDailyPlanning;
}

export interface PortableWorkspaceBackupV8 extends Omit<PortableWorkspaceBackupV7,'schemaVersion'> {
  schemaVersion:8;
}

export interface PortableWorkspaceBackupV9 extends Omit<PortableWorkspaceBackupV8,'schemaVersion'> {
  schemaVersion:9;
  handoverNotes:PortableHandoverData;
}

export interface PortableWorkspaceBackupV10 extends Omit<PortableWorkspaceBackupV9,'schemaVersion'|'inventory'> {
  schemaVersion:10;
  inventory:Omit<PortableWorkspaceBackupV9['inventory'],'orders'>&{orders:Array<PortableWorkspaceBackupV9['inventory']['orders'][number]&{useExistingStock:boolean}>};
}

export type PortableCurrentBackup = PortableWorkspaceBackupV10 | (Omit<PortableWorkspaceBackupV10,'schemaVersion'> & {schemaVersion:11});
