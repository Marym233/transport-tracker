// Runs Terraform in infra/, for example: npm run tf -- plan
// Terraform downloads very large plugins. This keeps them in your user folder,
// so OneDrive doesn't try to upload them.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { status, error } = spawnSync('terraform', process.argv.slice(2), {
  cwd: fileURLToPath(new URL('../infra/', import.meta.url)),
  env: { ...process.env, TF_DATA_DIR: join(homedir(), '.terraform-data', 'transport-tracker') },
  stdio: 'inherit',
});
if (error) console.error(`Could not start Terraform: ${error.message}`);
process.exit(status ?? 1);
