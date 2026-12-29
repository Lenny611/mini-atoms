ALTER TABLE "projects" ADD COLUMN "framework" TEXT NOT NULL DEFAULT 'react'
    CHECK ("framework" IN ('react', 'vue3'));
