import { MetadataApiClient } from 'twenty-client-sdk/metadata';
import { AppPath, navigate } from 'twenty-sdk/front-component';

import { type PageLayoutIds, pageLayoutIdOf } from '../check-queue/check-queue-model';
import { UPLOAD_PAGE_LAYOUT_ID } from '../upload/upload-ids';

export const openUploadPage = async () => {
  try {
    const result = (await new MetadataApiClient().query({
      getPageLayouts: { __args: { pageLayoutType: 'STANDALONE_PAGE' }, id: true, universalIdentifier: true },
    } as never)) as { getPageLayouts?: PageLayoutIds[] };
    const pageLayoutId = pageLayoutIdOf(result.getPageLayouts ?? [], UPLOAD_PAGE_LAYOUT_ID);
    if (pageLayoutId) return await navigate(AppPath.PageLayoutPage, { pageLayoutId });
  } catch (error) {
    console.error('Failed to find the Upload page:', error);
  }
  // home opens the sidebar's first page, which is Upload
  return navigate(AppPath.Index);
};
