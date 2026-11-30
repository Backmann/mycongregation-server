import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { GENERAL_CLEANING_TYPE } from './event-shape';

/**
 * Who keeps one kind of event and nothing else (R-09; Memorial R-40). The
 * controller's guard lets them in; assertKeeps holds them to their kind.
 * A new entry needs its own refusal in assertKeeps — the spec
 * (narrow-keepers.spec.ts) fails until the list and the refusals agree.
 */
export const NARROW_KEEPERS: readonly {
  holders: ResponsibilityType[];
  kind: string;
}[] = [
  {
    holders: [ResponsibilityType.CLEANING_COORDINATOR],
    kind: GENERAL_CLEANING_TYPE,
  },
  {
    holders: [
      ResponsibilityType.SERVICE_OVERSEER,
      ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
    ],
    kind: 'campaign',
  },
];
