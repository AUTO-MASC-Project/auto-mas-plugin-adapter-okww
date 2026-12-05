import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerNativeConfiguration } from './shared/game-plugins/native-config.ts'
import { okww, okwwNativeConfiguration } from './lib/game-plugins/okww.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(okww, { icon: new URL('./assets/okww.png', import.meta.url),
    apply: ctx => registerNativeConfiguration(ctx, dataDir, okww.id, okwwNativeConfiguration) })
}
