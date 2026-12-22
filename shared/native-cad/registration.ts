import { registerKind } from '../scene';
import { CAD_KIND, savedCadParamsSchema } from './saved';

registerKind(CAD_KIND, { params: savedCadParamsSchema, overlap: true, bounds: true });
