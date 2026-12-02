const fs = require('node:fs');
const path = require('node:path');
const source = path.resolve(__dirname, '..', '..', 'Mesh Optimizer');
const config = JSON.parse(fs.readFileSync(path.join(source, 'desktop', 'sea-config.json'), 'utf8'));
for (const name of Object.keys(config.assets)) {
  if (name.startsWith('assets/')) continue;
  const destination = path.join(__dirname, 'runtime', name);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(source, name), destination);
}
console.log('Home Page viewer runtime synchronized.');
