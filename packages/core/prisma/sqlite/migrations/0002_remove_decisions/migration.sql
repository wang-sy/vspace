-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "CommentDecider";
PRAGMA foreign_keys=on;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Comment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "nodeType" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "parentId" TEXT,
    "kind" TEXT NOT NULL,
    "authorId" TEXT,
    "actorId" TEXT,
    "via" TEXT NOT NULL,
    "clientName" TEXT,
    "body" TEXT NOT NULL DEFAULT '',
    "links" TEXT NOT NULL DEFAULT '[]',
    "event" TEXT,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "retracted" BOOLEAN NOT NULL DEFAULT false,
    "editedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_Comment" ("actorId", "authorId", "body", "clientName", "createdAt", "editedAt", "event", "id", "kind", "links", "nodeId", "nodeType", "parentId", "resolved", "retracted", "via") SELECT "actorId", "authorId", "body", "clientName", "createdAt", "editedAt", "event", "id", "kind", "links", "nodeId", "nodeType", "parentId", "resolved", "retracted", "via" FROM "Comment";
DROP TABLE "Comment";
ALTER TABLE "new_Comment" RENAME TO "Comment";
CREATE INDEX "Comment_nodeType_nodeId_createdAt_idx" ON "Comment"("nodeType", "nodeId", "createdAt");
CREATE INDEX "Comment_parentId_idx" ON "Comment"("parentId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

