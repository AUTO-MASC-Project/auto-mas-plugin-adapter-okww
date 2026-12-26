import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { Environment } from '@auto-mas/plugin-sdk/server/environment'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerNativeConfiguration } from '@auto-mas/plugin-sdk/server/native-config'
import { createOkww, okwwNativeConfiguration } from './lib/game-plugins/okww.ts'
import { okwwKind, okwwProvider } from './lib/game-plugins/okww-program.ts'

export default function createFeature({ dataDir, files }: FeatureRuntime) {
  const okww = createOkww(files.forPlugin('okww'))
  return adapterFeature(okww, { icon: new URL('./assets/okww.png', import.meta.url),
    apply(ctx) {
      registerNativeConfiguration(ctx, dataDir, okww.id, okwwNativeConfiguration)
      ctx.inject(['mas.environment'], scope => {
        const environment = scope.get('mas.environment') as Environment
        scope.effect(() => environment.installations.register(okwwKind, okwwProvider))
      })
    } })
}
