// Archive-only collection IDs: these remain locally stored but are never exposed by the viewer.
export const ARCHIVE_ONLY_OVERSEAS_IDS = Object.freeze(new Set([
  '191001','191002','191003','191004','191005','191006',
  '203001','203002','203003','203004','203005','203006','203007','203008','203009','203010','203011','203012',
  '380001','392001','702001','724001','724002','724003','724004','724005','764001','826001',
]));
export const isArchiveOnlyCollection = city => Boolean(city && ARCHIVE_ONLY_OVERSEAS_IDS.has(city.id));
