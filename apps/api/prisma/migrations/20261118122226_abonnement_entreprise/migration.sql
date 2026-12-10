-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "active_modules" TEXT[] DEFAULT ARRAY['conges', 'performance', 'postes', 'primes', 'rapports']::TEXT[],
ADD COLUMN     "max_employees" INTEGER,
ADD COLUMN     "status_changed_at" TIMESTAMP(3),
ADD COLUMN     "status_reason" VARCHAR(500);
