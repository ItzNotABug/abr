/** The ways to make a backup. They differ in what happens to Appwrite meanwhile. */
export interface BackupType {
    id: 'hot' | 'semi-hot' | 'cold';
    name: string;
    /** What users of the apps notice. */
    downtime: string;
    explanation: string;
    /** What's done to Appwrite's containers first, & undone afterwards. */
    interruption: 'none' | 'pause' | 'stop';
}

export const backupTypes: BackupType[] = [
    {
        id: 'hot',
        name: 'Hot',
        downtime: 'No downtime',
        explanation:
            'Databases are copied as of one moment. Files uploaded meanwhile may be missing.',
        interruption: 'none',
    },
    {
        id: 'semi-hot',
        name: 'Semi-hot',
        downtime: 'Paused while copying',
        explanation:
            'Apps wait or time out until the backup is done. Files and databases match exactly.',
        interruption: 'pause',
    },
    {
        id: 'cold',
        name: 'Cold',
        downtime: 'Stopped while copying',
        explanation:
            'Appwrite is stopped first and started again afterwards. Databases are closed cleanly. The longest downtime.',
        interruption: 'stop',
    },
];
