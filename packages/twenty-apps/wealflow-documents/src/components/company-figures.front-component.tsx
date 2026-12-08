import { defineFrontComponent, PageLayoutType } from 'twenty-sdk/define';

import { COMPANY_FIGURES_FRONT_COMPONENT_ID } from '../figures/figures-ids';
import { ProfileFigures } from './profile-figures';

const CompanyFigures = () => <ProfileFigures subject="company" />;

export default defineFrontComponent({
  universalIdentifier: COMPANY_FIGURES_FRONT_COMPONENT_ID,
  name: 'company-figures',
  description: 'A company’s key financial statement and T2 figures, one column a year; held values are only counted.',
  component: CompanyFigures,
  widgetAvailability: { pageLayoutType: PageLayoutType.RECORD_PAGE },
});
