const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
function run(args) {
  const result = spawnSync(process.execPath,args,{stdio:'inherit',env:process.env});
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run(['--import','tsx','tests/seed-browser-auth.ts']);
run(['--import','tsx','tests/browser-auth-setup.ts']);
run(['tests/browser-auth.cjs']);
const files = JSON.parse(fs.readFileSync(path.join(__dirname,'browser-suite.json'),'utf8'));
for (const file of files) run(['--require','./tests/browser-auth-fixture.cjs',file]);
