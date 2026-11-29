-- DropIndex
DROP INDEX "Comment_isDecision_decidedAt_idx";

-- AlterTable
ALTER TABLE "Comment" DROP COLUMN "decidedAt",
DROP COLUMN "isDecision",
DROP COLUMN "supersededBy";

-- DropTable
DROP TABLE "CommentDecider";

