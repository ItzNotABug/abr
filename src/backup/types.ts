import type { BackupDetails } from '../archive/details';

/** The ways to make a backup. They differ in what happens to Appwrite meanwhile. */
export interface BackupType {
    id: BackupDetails['type'];
    /** What happens to Appwrite. */
    name: string;
    /** What users of the apps notice. */
    downtime: string;
    /** What's good about it, & what to look out for. */
    benefits: string[];
    caution: string;
    /** When another type is the better one. */
    advice: string;
    /** What's done to Appwrite's containers first, & undone afterwards. */
    interruption: 'none' | 'pause' | 'stop';
}

/** The one without downtime comes first. */
export const backupTypes: BackupType[] = [
    {
        id: 'hot',
        name: 'Keep it running',
        downtime: 'No downtime',
        benefits: ['Each database as of one moment', 'Users notice nothing'],
        caution: 'Files added or deleted meanwhile may be missing',
        advice: 'Files and databases must match exactly? Then pause it.',
        interruption: 'none',
    },
    {
        id: 'semi-hot',
        name: 'Pause it',
        downtime: 'Apps wait until it’s done',
        benefits: [
            'Files and databases match exactly',
            'Works without a login to the databases',
        ],
        caution: 'Requests hang or time out meanwhile',
        advice: 'A short break at night is fine? Then this is the exact copy.',
        interruption: 'pause',
    },
    {
        id: 'cold',
        name: 'Stop it',
        downtime: 'Appwrite is off until it’s done',
        benefits: [
            'Files and databases match exactly',
            'Databases are closed cleanly',
        ],
        caution: 'The longest downtime, as Appwrite starts again afterwards',
        advice: 'Best before an upgrade or a move to another server.',
        interruption: 'stop',
    },
];

export function backupType(id: BackupType['id']): BackupType {
    return backupTypes.find((type) => type.id === id)!;
}
