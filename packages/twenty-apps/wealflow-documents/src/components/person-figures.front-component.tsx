import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';

import { PERSON_FIGURES_FRONT_COMPONENT_ID } from '../figures/figures-ids';
import { ProfileFigures } from './profile-figures';

const PersonFigures = () => <ProfileFigures subject="person" />;

export default defineFrontComponent({
  universalIdentifier: PERSON_FIGURES_FRONT_COMPONENT_ID,
  name: 'person-figures',
  description: 'A client’s key T1 and notice of assessment figures, one column a year; held values are only counted.',
  component: PersonFigures,
  widgetAvailability: { pageLayoutType: PageLayoutType.RECORD_PAGE },
});
