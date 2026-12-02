import type { ScreenProps } from "../app/screenProps";
import { useWallet, useWalletController } from "../wallet/WalletProvider";
import { NewScreens } from "./NewScreens";

/** The new screens with what they read from the wallet provider: each wallet's own name, what a failed connect said, disconnect and the wallets this browser has. */
export function NewScreensWired(p: ScreenProps) {
  const wallet = useWallet();
  const controller = useWalletController();
  return <NewScreens {...p} walletNames={wallet.names} walletIcons={wallet.icons} walletError={wallet.error} walletErrorView={wallet.errorView ?? null} onDisconnect={(lane) => { void controller.disconnect(lane); }} listWallets={() => controller.list()} />;
}
