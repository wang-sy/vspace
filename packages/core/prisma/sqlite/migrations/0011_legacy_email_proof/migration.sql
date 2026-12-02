ALTER TABLE "User" ADD COLUMN "legacyEmailHash" TEXT;
CREATE UNIQUE INDEX "User_legacyEmailHash_key" ON "User"("legacyEmailHash");
ALTER TABLE "User" ADD COLUMN "legacyUnionIdHash" TEXT;
CREATE UNIQUE INDEX "User_legacyUnionIdHash_key" ON "User"("legacyUnionIdHash");
