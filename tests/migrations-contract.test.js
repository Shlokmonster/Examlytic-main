import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Static checks for every migration written from the backend-wiring phase on
 * (version >= 20261129000000). Older files are covered by
 * tests/security-authorization.test.js.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(__dirname, '../supabase/migrations');
const FIRST_VERSION = 20261129000000;

const files = fs
  .readdirSync(dir)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .filter((f) => Number(f.slice(0, 14)) >= FIRST_VERSION)
  .map((f) => ({ name: f, sql: fs.readFileSync(path.join(dir, f), 'utf8') }));

// Split a file into CREATE FUNCTION blocks: { name, body }
function functionsOf(sql) {
  const out = [];
  const re = /CREATE OR REPLACE FUNCTION\s+public\.([a-z0-9_]+)\s*\(([\s\S]*?)\$\$;/gi;
  let m;
  while ((m = re.exec(sql))) out.push({ name: m[1].toLowerCase(), body: m[0] });
  return out;
}

describe('Migration contract (backend-wiring migrations)', () => {
  it('all migration versions are 14 digits and unique', () => {
    const versions = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => f.split('_')[0]);
    versions.forEach((v) => assert.match(v, /^\d{14}$/, `bad version ${v}`));
    assert.equal(new Set(versions).size, versions.length, 'duplicate migration versions');
  });

  for (const { name, sql } of files) {
    describe(name, () => {
      it('contains no destructive data statements', () => {
        assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
        assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
        assert.doesNotMatch(sql, /\bDELETE\s+FROM\s+public\./i);
        assert.doesNotMatch(sql, /\bDROP\s+COLUMN\b/i);
      });

      it('does not wrap itself in a transaction', () => {
        assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im);
      });

      it('reloads the PostgREST schema cache', () => {
        assert.match(sql, /NOTIFY\s+pgrst\s*,\s*'reload schema'/i);
      });

      for (const fn of functionsOf(sql)) {
        if (/SECURITY\s+DEFINER/i.test(fn.body)) {
          it(`${fn.name}: definer function pins search_path and is not executable by anon`, () => {
            assert.match(fn.body, /SET\s+search_path\s*=\s*public\s*,\s*pg_temp/i);
            assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn.name}\\([^)]*\\) FROM anon;`, 'i'));
            assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn.name}\\([^)]*\\) FROM PUBLIC;`, 'i'));
          });
        }

        if (/^protect_/.test(fn.name)) {
          it(`${fn.name}: protection trigger is SECURITY INVOKER with the current_user guard`, () => {
            // A DEFINER trigger would always see the owner as current_user and skip every rule.
            assert.match(fn.body, /SECURITY\s+INVOKER/i);
            assert.doesNotMatch(fn.body, /SECURITY\s+DEFINER/i);
            assert.match(fn.body, /current_user\s+NOT\s+IN\s*\(\s*'anon'\s*,\s*'authenticated'\s*\)/i);
          });
        }

        if (/^admin_/.test(fn.name)) {
          it(`${fn.name}: admin RPC checks examlytic_is_admin()`, () => {
            assert.match(fn.body, /examlytic_is_admin\(\)/i);
          });
        }
      }
    });
  }
});
