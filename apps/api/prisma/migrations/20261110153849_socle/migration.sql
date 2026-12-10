-- CreateTable
CREATE TABLE "seed_run" (
    "key" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seed_run_pkey" PRIMARY KEY ("key")
);
