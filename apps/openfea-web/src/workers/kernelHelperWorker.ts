import { runKernelHelper, type KernelHelperStart } from "@openfea/kernel/helper";

// One helper thread of the numerical kernel. It blocks inside the kernel until
// the solve worker that started it goes away.
self.addEventListener("message", (event: MessageEvent<KernelHelperStart>) => runKernelHelper(event.data), { once: true });
