import { AppPath, navigate } from 'twenty-sdk/front-component';

import { type ReviewOrigin } from '../review/review-origin';

export const openReviewOrigin = (origin: ReviewOrigin) =>
  origin.kind === 'dashboard'
    ? navigate(AppPath.RecordShowPage, { objectNameSingular: 'dashboard', objectRecordId: origin.dashboardId })
    : navigate(AppPath.PageLayoutPage, { pageLayoutId: origin.pageLayoutId });
