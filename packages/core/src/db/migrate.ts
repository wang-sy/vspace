import { openDatabase } from './index.js';

// Initial bootstrap using the ORM's schema generator. Later upgrades require versioned migrations.
const orm = await openDatabase();
try {
  await orm.schema.update();
} finally {
  await orm.close();
}
