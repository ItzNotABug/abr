/** What happens to Appwrite during a backup: it keeps running, is paused or is stopped. */
export const backupTypes = ['hot', 'semi-hot', 'cold'] as const;

export type BackupType = (typeof backupTypes)[number];
