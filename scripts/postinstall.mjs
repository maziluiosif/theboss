import { chmodSync, globSync } from 'node:fs';

// node-pty publishes this macOS helper without permission to run, so no terminal could start.
for (const helper of globSync('node_modules/node-pty/prebuilds/darwin-*/spawn-helper')) chmodSync(helper, 0o755);
