import { statSync } from 'node:fs';
import { configDefaults, defineConfig, normalizePath } from 'vite-plus';
import { BaseSequencer, type TestSpecification } from 'vite-plus/test/node';

const root = normalizePath(__dirname);

class SizeBalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return files;
    return files
      .map(file => ({ file, size: statSync(file.moduleId).size }))
      .sort((a, b) => b.size - a.size || a.file.moduleId.localeCompare(b.file.moduleId))
      .filter((_, position) => position % shard.count === shard.index - 1)
      .map(({ file }) => file);
  }
}

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    maxWorkers: 4,
    sequence: { sequencer: SizeBalancedSequencer },
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      '**/__fixtures__/**',
      'apps/cli/bin/**',
      'apps/native-host/bin/**',
      'apps/native-host/manifests/**',
      'install.sh',
      'README.md',
    ].map(pattern => `${root}/${pattern}`),
    setupFiles: ['./apps/extension/src/test/setup.ts'],
    include: ['apps/**/*.test.ts', 'apps/**/*.test.tsx', 'packages/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
    },
  },
});
