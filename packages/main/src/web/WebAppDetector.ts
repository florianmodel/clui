import * as fs from 'fs';
import * as path from 'path';

export interface WebAppDefinition {
  packageManager: 'npm';
  startScript: string;
  setupScript?: string;
  framework?: string;
}

interface PackageJson {
  bin?: string | Record<string, string>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const WEB_DEPENDENCIES = [
  'vite', 'next', 'react-scripts', 'astro', '@angular/core', '@sveltejs/kit',
  'vue', 'nuxt', 'parcel', 'webpack-dev-server',
];

export class WebAppDetector {
  static detect(repoDir: string): WebAppDefinition | null {
    const packagePath = path.join(repoDir, 'package.json');
    if (!fs.existsSync(packagePath)) return null;

    try {
      const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as PackageJson;
      if (pkg.bin) return null;

      const scripts = pkg.scripts ?? {};
      const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
      const startScript = ['dev', 'start', 'serve', 'preview'].find(name =>
        typeof scripts[name] === 'string' && scripts[name].trim());
      if (!startScript) return null;
      const command = scripts[startScript];
      const direct = command.match(/^(vite|next|astro|nuxt|ng)(?:\s|$)/)?.[1];
      const framework = direct === 'ng' ? '@angular/core' : direct ?? WEB_DEPENDENCIES.find((name) => name in dependencies);
      const scriptEntries = Object.entries(scripts);
      const looksWeb = !!framework || scriptEntries.some(([, command]) =>
        /\b(vite|next|astro|nuxt|react-scripts|webpack-dev-server|serve\b|http-server)\b/i.test(command),
      );
      if (!looksWeb) return null;

      return {
        packageManager: 'npm',
        startScript,
        setupScript: scripts['setup:local'] ? 'setup:local' : undefined,
        framework,
      };
    } catch {
      return null;
    }
  }
}
