import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API_ENTRY = resolve(REPO_ROOT, 'api/index.ts');

function isTypeOnlyImportDeclaration(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false; // side-effect import
  if (clause.isTypeOnly) return true;
  if (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    return (
      clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((el) => el.isTypeOnly)
    );
  }
  return false;
}

function isTypeOnlyExportDeclaration(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    return (
      node.exportClause.elements.length > 0 &&
      node.exportClause.elements.every((el) => el.isTypeOnly)
    );
  }
  return false;
}

function extractRuntimeModuleSpecifiers(filePath: string): string[] {
  const sourceText = readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ESNext, true);
  const specifiers: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypeOnlyImportDeclaration(node)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypeOnlyExportDeclaration(node)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return specifiers;
}

function resolveTsSourceFromJsSpecifier(fromFile: string, specifier: string): string | null {
  const baseDir = dirname(fromFile);
  const stripped = specifier.replace(/\.js$/, '');
  const candidates = [
    resolve(baseDir, `${stripped}.ts`),
    resolve(baseDir, `${stripped}.tsx`),
    resolve(baseDir, `${stripped}.js`),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

describe('Vercel Node.js ESM compatibility for api/index.ts', () => {
  it('uses only Node.js-compatible relative .js specifiers (no @/ aliases or extensionless imports) in runtime dependency graph', () => {
    const visited = new Set<string>();
    const queue: string[] = [API_ENTRY];
    const violations: string[] = [];

    while (queue.length > 0) {
      const currentFile = queue.shift()!;
      if (visited.has(currentFile)) continue;
      visited.add(currentFile);

      const specifiers = extractRuntimeModuleSpecifiers(currentFile);
      for (const specifier of specifiers) {
        if (specifier.startsWith('@/')) {
          violations.push(`${currentFile}: disallowed Vite alias "${specifier}"`);
          continue;
        }

        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          if (!specifier.endsWith('.js')) {
            violations.push(`${currentFile}: relative runtime import "${specifier}" must end with .js`);
            continue;
          }

          const resolved = resolveTsSourceFromJsSpecifier(currentFile, specifier);
          if (!resolved) {
            violations.push(`${currentFile}: relative runtime import "${specifier}" could not be resolved to a source file`);
            continue;
          }

          if (!visited.has(resolved)) {
            queue.push(resolved);
          }
        }
      }
    }

    expect(visited.size).toBeGreaterThan(5);
    expect(violations).toEqual([]);
  });

  it('compiles api/index.ts to ESM and serves /api/auth/capabilities and /api/auth/login under real Node.js', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'pt-vercel-esm-'));

    try {
      const compilerOptions: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        baseUrl: REPO_ROOT,
        paths: { '@/*': ['src/*'] },
        rootDir: REPO_ROOT,
        outDir: tmpDir,
        noEmit: false,
        skipLibCheck: true,
        esModuleInterop: false,
        allowSyntheticDefaultImports: true,
        resolveJsonModule: true,
      };

      const program = ts.createProgram([API_ENTRY], compilerOptions);
      const emitResult = program.emit();
      expect(emitResult.emitSkipped).toBe(false);

      writeFileSync(join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
      symlinkSync(join(REPO_ROOT, 'node_modules'), join(tmpDir, 'node_modules'), 'dir');

      const compiledEntryUrl = pathToFileURL(join(tmpDir, 'api/index.js')).href;
      const script = `
        const mod = await import(${JSON.stringify(compiledEntryUrl)});
        const handler = mod.default;

        const capRes = await handler.fetch(new Request('http://localhost/api/auth/capabilities'));
        const capBody = await capRes.json();

        const loginRes = await handler.fetch(new Request('http://localhost/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          body: JSON.stringify({ email: 'missing@example.com', password: 'wrong-password' }),
        }));
        const loginBody = await loginRes.json();

        console.log(JSON.stringify({
          capStatus: capRes.status,
          capBody,
          loginStatus: loginRes.status,
          loginBody,
        }));
      `;

      const cleanEnv: Record<string, string | undefined> = {
        ...process.env,
        NODE_ENV: 'test',
      };
      delete cleanEnv.VERCEL;
      delete cleanEnv.UPSTASH_REDIS_REST_URL;
      delete cleanEnv.UPSTASH_REDIS_REST_TOKEN;
      delete cleanEnv.REDIS_URL;

      const stdout = execFileSync('node', ['--input-type=module', '-e', script], {
        cwd: tmpDir,
        env: cleanEnv,
        encoding: 'utf8',
      });

      const result = JSON.parse(stdout.trim());
      expect(result.capStatus).toBe(200);
      expect(typeof result.capBody.demoLoginAvailable).toBe('boolean');
      expect(result.loginStatus).toBe(401);
      expect(typeof result.loginBody.error).toBe('string');
      expect(result.loginBody.error.length).toBeGreaterThan(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);
});
