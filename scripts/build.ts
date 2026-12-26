import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import manifest from '../package.json';

/**
 * Builds the npm packages into `dist`: one with the program for each platform, and `abr`, which starts the right one.
 *
 * `--aot` only builds for the system it runs on, so this needs a Mac with Docker: Linux programs come from containers.
 */
const compile = [
    'build',
    'src/main.ts',
    '--compile',
    '--aot',
    '--minify',
    // ABR runs next to other people's files, none of them may change how it works.
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
];
const platforms = [
    { os: 'linux', cpu: 'x64' },
    { os: 'linux', cpu: 'arm64' },
    { os: 'darwin', cpu: 'arm64' },
];

const root = path.join(import.meta.dir, '..');
const dist = path.join(root, 'dist');
const { name, version, description, author, license, homepage, repository } =
    manifest;
const shared = { version, description, author, license, homepage, repository };

function run(command: string, args: string[]): void {
    const { status } = spawnSync(command, args, {
        cwd: root,
        stdio: 'inherit',
    });
    if (status !== 0) process.exit(status ?? 1);
}

function writePackage(folder: string, content: object): void {
    fs.writeFileSync(
        path.join(dist, folder, 'package.json'),
        `${JSON.stringify(content, null, 2)}\n`,
    );
}

fs.rmSync(dist, { recursive: true, force: true });
// OpenTUI's native library for every platform, not only this one.
run('bun', ['install', '--frozen-lockfile', '--os=*', '--cpu=*']);
for (const { os, cpu } of platforms) {
    const folder = `abr-${os}-${cpu}`;
    const output = ['--outfile', `dist/${folder}/abr`];
    fs.mkdirSync(path.join(dist, folder), { recursive: true });
    if (os === process.platform && cpu === process.arch) {
        run('bun', [...compile, ...output]);
    } else {
        run('docker', [
            'run',
            '--rm',
            '--platform',
            `${os}/${cpu === 'x64' ? 'amd64' : cpu}`,
            '--volume',
            `${root}:/abr`,
            '--workdir',
            '/abr',
            `oven/bun:${Bun.version}`,
            'bun',
            ...compile,
            ...output,
        ]);
    }
    writePackage(folder, {
        name: `${name}-${os}-${cpu}`,
        ...shared,
        os: [os],
        cpu: [cpu],
    });
}

fs.mkdirSync(path.join(dist, 'abr'));
fs.copyFileSync(path.join(root, 'scripts/abr'), path.join(dist, 'abr/abr'));
fs.chmodSync(path.join(dist, 'abr/abr'), 0o755);
for (const file of ['README.md', 'LICENSE.md']) {
    fs.copyFileSync(path.join(root, file), path.join(dist, 'abr', file));
}
writePackage('abr', {
    name,
    ...shared,
    bin: { abr: 'abr' },
    optionalDependencies: Object.fromEntries(
        platforms.map(({ os, cpu }) => [`${name}-${os}-${cpu}`, version]),
    ),
});
