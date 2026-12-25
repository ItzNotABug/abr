import { afterAll, beforeAll, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

let folder: string;

beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-split-'));
    // the parts stay readable, compressing them isn't what's tested.
    fs.writeFileSync(path.join(folder, 'zstd'), '#!/bin/sh\nexec cat\n', {
        mode: 0o755,
    });
});
afterAll(() => fs.rmSync(folder, { recursive: true }));

/** Splits a dump & returns its parts by name. */
function split(dump: string) {
    const target = fs.mkdtempSync(path.join(folder, 'dump-'));
    const { status, stderr } = spawnSync(
        'perl',
        [path.join(import.meta.dir, '../src/databases/split-dump.pl'), target],
        {
            input: dump,
            encoding: 'utf8',
            env: { ...process.env, PATH: `${folder}:${process.env.PATH}` },
        },
    );
    const parts = Object.fromEntries(
        fs
            .readdirSync(target)
            .filter((name) => name.endsWith('.zst'))
            .map((name) => [
                name.replace('.sql.zst', ''),
                fs.readFileSync(path.join(target, name), 'utf8'),
            ]),
    );
    const tables = fs.readFileSync(path.join(target, 'tables'), 'utf8');
    return { status, stderr, parts, tables };
}

const table = (name: string) =>
    `--\n-- Table structure for table \`${name}\`\n--\nCREATE TABLE \`${name}\` (id INT);\nINSERT INTO \`${name}\` VALUES (1);\n`;
const end = '-- Dump completed on 2026-12-25\n';
const start =
    'SET NAMES utf8mb4;\n--\n-- Current Database: `shop`\n--\nCREATE DATABASE `shop`;\nUSE `shop`;\n';

test('tables go apart from what comes before & after them', () => {
    const { status, parts, stderr } = split(
        `${start}${table('orders')}-- Dumping routines for database 'shop'\nCREATE PROCEDURE p() SELECT 1;\n${end}`,
    );
    expect(status).toBe(0);
    expect(Object.keys(parts).sort()).toEqual(['first', 'last', 'tables-1']);
    expect(parts.first).toContain('CREATE DATABASE `shop`');
    expect(parts.first).not.toContain('orders');
    expect(parts['tables-1']).toContain('INSERT INTO `orders`');
    expect(parts.last).toContain('CREATE PROCEDURE');
    // every part works on its own.
    for (const part of Object.values(parts)) {
        expect(part).toStartWith('SET NAMES utf8mb4;');
        expect(part).toContain('USE `shop`;');
    }
    expect(stderr).toContain('@0 orders');
});

test('code that looks like a dump stays where it is', () => {
    const body =
        '-- Table structure for table `ghost`\n-- Current Database: `ghost`\n-- Dump completed\n';
    const { status, parts, tables } = split(
        `${start}${table('orders')}DELIMITER ;;\nCREATE TRIGGER t AFTER INSERT ON orders FOR EACH ROW BEGIN\n${body}END ;;\nDELIMITER ;\n${table('items')}${end}`,
    );
    expect(status).toBe(0);
    expect(Object.keys(parts).sort()).toEqual(['first', 'last', 'tables-1']);
    expect(parts['tables-1']).toContain(body);
    expect(parts['tables-1']).toContain('CREATE TABLE `items`');
    expect(tables).toBe('`shop`.`orders`\n`shop`.`items`\n');
});

test('a dump that ended early fails', () => {
    const { status, stderr } = split(`${start}${table('orders')}`);
    expect(status).not.toBe(0);
    expect(stderr).toContain('The dump ended early.');
});

test('without a folder nothing is written elsewhere', () => {
    const { status } = spawnSync(
        'perl',
        [path.join(import.meta.dir, '../src/databases/split-dump.pl')],
        { input: `${start}${table('orders')}${end}` },
    );
    expect(status).not.toBe(0);
});
