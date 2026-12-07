import { customType } from 'drizzle-orm/pg-core';

/** Postgres `tsvector` (full-text search). Only used as a generated column; read as its text form. */
export const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
});
