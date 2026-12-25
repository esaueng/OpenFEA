/**
 * The reload that moves this page to a new version. A page that is already on its way to another address
 * leaves it out, because a reload would replace that navigation and bring the old address back.
 * If the page stays after all, public/sw-force-refresh.js moves it a little later.
 */
export function createUpdateReload(page: Pick<Window, "addEventListener"> & { readonly location: Pick<Location, "reload"> }): () => void {
  let isLeaving = false;
  page.addEventListener("beforeunload", () => { isLeaving = true; });
  // The browser can bring a page that was left back as it was.
  page.addEventListener("pageshow", () => { isLeaving = false; });
  return () => {
    if (!isLeaving) page.location.reload();
  };
}
