import { requireOptionalNativeModule } from 'expo';

/**
 * The liquid edge of the back gesture (BackEdgeModule.kt). It draws by itself while it watches. Null on a build without it.
 */
const BackEdge = requireOptionalNativeModule<{ watch(on: boolean): void }>('GlintBackEdge');
export default BackEdge;
