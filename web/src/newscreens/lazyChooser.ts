import { lazy } from "react";

/** The wallet chooser, fetched when it is first opened (as the wallet control's always was), not with the page. */
export const LazyChooser = lazy(() => import("../wallet/WalletChooser"));
