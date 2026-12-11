// データのディレクトリ、添付、自動 export には、本文・添付・パスワードの hash・セッションが入る。knot が新しく作る
// ディレクトリとファイルはこの mode にして、同じ host の他の利用者が、アプリの認証を通らずに読めないようにする
// （#131、#132）。すでにあるディレクトリの mode は変えない（運用する人が決める。docs/ops.md）。
export const OWNER_ONLY_DIR_MODE = 0o700;
export const OWNER_ONLY_FILE_MODE = 0o600;
