import { boards, refreshBoard } from './lib/discovery.js';
import { prisma } from './lib/prisma.js';
// These sources complement the Python board and employer collectors.
const feedKeys = new Set(['internshala', 'timesjobs', 'himalayas', 'remotive', 'jobicy-india']);
try {
    for (const board of boards().filter(source => feedKeys.has(source.key))) {
        try {
            // Public feed pages can be partial. A missing entry is insufficient closure evidence.
            const counts = await refreshBoard({ ...board, complete: false });
            console.info(JSON.stringify({ board: board.key, ...counts }));
        }
        catch (error) {
            process.exitCode = 1;
            console.error(board.key, error instanceof Error ? error.message : 'collection failed');
        }
    }
}
finally {
    await prisma.$disconnect();
}
