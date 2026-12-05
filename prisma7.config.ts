/**
 * File: prisma7.config.ts
 * Purpose: Prisma CLI settings: schema location, migrations,
 *          seed command, and database connection.
 */

// Prisma 7 doesn't read .env automatically, so we load it here
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  // The file that describes our tables
  schema: "prisma/schema.prisma",

  migrations: {
    // Each schema change is saved as a SQL migration here
    path: "prisma/migrations",
    // Command run by "npx prisma db seed"
    seed: "tsx prisma/seed.ts",
  },

  // Database connection, taken from .env
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});