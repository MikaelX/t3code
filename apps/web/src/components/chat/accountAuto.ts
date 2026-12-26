import { createContext } from "react";

/** The thread's "Auto" account entry for the model picker; absent where none is offered. */
export const AccountAutoContext = createContext<{
  readonly selected: boolean;
  readonly onSelect: () => void;
} | null>(null);
