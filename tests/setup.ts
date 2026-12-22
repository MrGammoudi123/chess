import { config } from "dotenv";

// Loads DATABASE_URL for the integration tests, exactly as the app does.
config({ quiet: true });
