import { sql } from "drizzle-orm";
import { mediaAssetsTable, mediaTable } from "./schema.js";

export function playableAssetExists() {
  return sql`exists (
    select 1 from ${mediaAssetsTable}
    where ${mediaAssetsTable.mediaId} = ${mediaTable.id}
      and ${mediaAssetsTable.storageScope} = 'PUBLIC'
      and ${mediaAssetsTable.kind} = 'HLS_PLAYLIST'
      and ${mediaAssetsTable.objectKey} like '%/master.m3u8'
      and ${mediaAssetsTable.processingRunId} is not distinct from ${mediaTable.processingRunId}
  )`;
}
