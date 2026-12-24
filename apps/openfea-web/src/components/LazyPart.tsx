import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";

/** Its file did not come. */
class LoadError extends Error {}

/**
 * A part of the app that has a file of its own. Where that does not come, `failed` stands in the place
 * of the part, and the rest of the app goes on. It is asked for again there, or when the part is next opened.
 * Any other error is still one of the whole app.
 */
export function lazyPart<Props extends object>(load: () => Promise<ComponentType<Props>>, failed: (retry: () => void, props: Props) => ReactNode): ComponentType<Props> {
  let isLost = false;
  const ask = () => {
    isLost = false;
    return lazy(() => load().then((part) => ({ default: part }), (cause: unknown) => {
      isLost = true;
      throw new LoadError("A part of the app did not load", { cause });
    }));
  };
  let Part = ask();
  return class LazyPart extends Component<Props, { error: Error | null }> {
    state = { error: null as Error | null };

    constructor(props: Props) {
      super(props);
      if (isLost) Part = ask();
    }

    static getDerivedStateFromError(error: Error) {
      return { error };
    }

    retry = () => {
      Part = ask();
      this.setState({ error: null });
    };

    render() {
      const { error } = this.state;
      if (!error) return <Suspense fallback={null}><Part {...this.props} /></Suspense>;
      if (error instanceof LoadError) return failed(this.retry, this.props);
      throw error;
    }
  };
}
