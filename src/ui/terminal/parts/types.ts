import type { BackupType } from '../../../archive/details';
import { below, type Canvas, type Rect } from '../canvas';
import { drawNote } from './facts';

interface TypeTexts {
    /** What happens to Appwrite. */
    name: string;
    /** What users of the apps notice. */
    downtime: string;
    benefits: string[];
    caution: string;
    /** When another type is the better one. */
    advice: string;
}

export const typeTexts: Record<BackupType, TypeTexts> = {
    hot: {
        name: 'Keep it running',
        downtime: 'No downtime',
        benefits: ['Each database as of one moment', 'Users notice nothing'],
        caution: 'Files added or deleted meanwhile may be missing',
        advice: 'Files and databases must match exactly? Then pause it.',
    },
    'semi-hot': {
        name: 'Pause it',
        downtime: 'Apps wait until it’s done',
        benefits: [
            'Files and databases match exactly',
            'Works without a login to the databases',
        ],
        caution: 'Requests hang or time out meanwhile',
        advice: 'A short break at night is fine? Then this is the exact copy.',
    },
    cold: {
        name: 'Stop it',
        downtime: 'Appwrite is off until it’s done',
        benefits: [
            'Files and databases match exactly',
            'Databases are closed cleanly',
        ],
        caution: 'The longest downtime, as Appwrite starts again afterwards',
        advice: 'Best before an upgrade or a move to another server.',
    },
};

export function drawBenefits(
    canvas: Canvas,
    rect: Rect,
    type: BackupType,
): void {
    const { benefits, caution, advice } = typeTexts[type];
    const inner = canvas.panel(rect, 'What you get');
    const gap = canvas.size === 'small' ? 0 : 1;
    let y = inner.y;
    for (const benefit of benefits) {
        y = drawNote(canvas, below(inner, y), '✓', benefit);
    }
    y = drawNote(canvas, below(inner, y + gap), '!', caution);
    canvas.paragraph(below(inner, y + 1), advice, { color: 'muted' });
}
