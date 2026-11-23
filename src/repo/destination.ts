import { environment, LocalStorage } from "@raycast/api";

import { createDestinationLock } from "./destination-lock";
import { createDestinationRepository } from "./destination-storage";

export const destinationRepo = createDestinationRepository(
  LocalStorage,
  createDestinationLock(environment.supportPath),
);
