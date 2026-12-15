import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerNativeConfiguration } from '@auto-mas/plugin-sdk/server/native-config'
import { createOkww, okwwNativeConfiguration } from './lib/game-plugins/okww.ts'
import { registerPlans } from './lib/game-plugins/okww-plans.ts'

export default function createFeature({ dataDir, files }: FeatureRuntime) {
  const okww = createOkww(files.forPlugin('okww'))
  return adapterFeature(okww, { icon: new URL('./assets/okww.png', import.meta.url),
    apply: ctx => {
      registerNativeConfiguration(ctx, dataDir, okww.id, okwwNativeConfiguration)
      registerPlans(ctx)
    } })
}
