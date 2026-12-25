import { expect } from 'chai';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { buildLambdaZip, run, runtimeFiles } from '../../scripts/build-lambda-zip.js';

const RUNTIME_FILES = ['index.js', 'package-lock.json', 'package.json', 'stationVariants.json'];

function writeFile(path, content = '') {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
}

/** All files below a directory, as sorted paths relative to it. */
function listFiles(directory) {
    return readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
        .sort();
}

describe('Lambda zip build', function () {
    it('packages only runtime modules, package manifests, and stationVariants.json', function () {
        expect(
            runtimeFiles([
                'index.js',
                'api.js',
                'eslint.config.js',
                'package.json',
                'package-lock.json',
                'jsconfig.json',
                'output.json',
                'stationVariants.json',
                'event.json',
                '.env',
                'README.md',
            ]),
        ).to.deep.equal([
            'api.js',
            'index.js',
            'package-lock.json',
            'package.json',
            'stationVariants.json',
        ]);
    });

    describe('buildLambdaZip', function () {
        let fixtureDirectory;
        let lambdaDirectory;
        let zipFile;

        beforeEach(function () {
            fixtureDirectory = mkdtempSync(join(tmpdir(), 'pegel-online-zip-test-'));
            lambdaDirectory = join(fixtureDirectory, 'lambda');
            zipFile = join(fixtureDirectory, 'out', 'lambda.zip');
            for (const file of [...RUNTIME_FILES, 'eslint.config.js', 'jsconfig.json', 'output.json', 'event.json', 'README.md']) {
                writeFile(join(lambdaDirectory, file), file);
            }
            writeFile(join(lambdaDirectory, '.npmrc'), 'save-exact=true\n');
            writeFile(join(lambdaDirectory, 'test', 'unit', 'example.js'));
            writeFile(join(lambdaDirectory, 'node_modules', 'mocha', 'index.js'), 'local dev dependency');
            writeFile(zipFile, 'stale archive');
        });

        afterEach(function () {
            rmSync(fixtureDirectory, { recursive: true, force: true });
        });

        it('installs production dependencies in a staging directory and zips only runtime files', function () {
            const calls = [];
            const files = buildLambdaZip(lambdaDirectory, zipFile, {
                run(command, args, cwd) {
                    calls.push({
                        command,
                        args,
                        cwd,
                        stagedFiles: listFiles(cwd),
                        npmrc: existsSync(join(cwd, '.npmrc')) ? readFileSync(join(cwd, '.npmrc'), 'utf8') : undefined,
                        staleZipExists: existsSync(zipFile),
                    });
                    if (command === 'npm') writeFile(join(cwd, 'node_modules', 'winston', 'index.js'));
                    if (command === 'zip') writeFile(args[1], 'new archive');
                },
            });

            expect(files).to.deep.equal(RUNTIME_FILES);
            expect(calls.map(({ command, args }) => [command, args])).to.deep.equal([
                ['npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']],
                ['zip', ['-qr', zipFile, '.']],
            ]);

            const [install, zip] = calls;
            expect(install.cwd).to.not.equal(lambdaDirectory);
            expect(zip.cwd).to.equal(install.cwd);
            expect(install.npmrc).to.equal('save-exact=true\n');
            expect(install.stagedFiles).to.deep.equal(['.npmrc', ...RUNTIME_FILES]);
            expect(zip.npmrc).to.equal(undefined);
            expect(zip.staleZipExists).to.equal(false);
            expect(zip.stagedFiles).to.deep.equal([...RUNTIME_FILES, 'node_modules/winston/index.js'].sort());

            expect(readFileSync(zipFile, 'utf8')).to.equal('new archive');
            expect(listFiles(join(lambdaDirectory, 'node_modules'))).to.deep.equal(['mocha/index.js']);
            expect(existsSync(install.cwd)).to.equal(false);
        });

        it('removes the staging directory and skips zipping when npm fails', function () {
            const calls = [];
            let stagingDirectory;
            expect(() =>
                buildLambdaZip(lambdaDirectory, zipFile, {
                    run(command, args, cwd) {
                        calls.push(command);
                        stagingDirectory = cwd;
                        writeFile(join(cwd, 'node_modules', 'partial', 'index.js'));
                        run(process.execPath, ['-e', 'process.exit(3)'], cwd);
                    },
                }),
            ).to.throw(/exited with status 3/);

            expect(calls).to.deep.equal(['npm']);
            expect(existsSync(stagingDirectory)).to.equal(false);
            expect(readFileSync(zipFile, 'utf8')).to.equal('stale archive');
            expect(listFiles(join(lambdaDirectory, 'node_modules'))).to.deep.equal(['mocha/index.js']);
        });
    });

    describe('run', function () {
        it('throws when a command cannot be started', function () {
            expect(() => run('pegel-online-no-such-command', [], tmpdir())).to.throw(/ENOENT/);
        });
    });
});
