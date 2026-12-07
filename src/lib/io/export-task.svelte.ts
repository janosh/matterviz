// The one export a pane runs at a time: how far along it is and how to cancel it. Passed to
// ExportPane as `task`, which shows the progress bar and its cancel button.
export class ExportTask {
  running = $state<{ label: string; progress: number } | null>(null)
  #controller: AbortController | undefined

  cancel = () => this.#controller?.abort()

  // `percent` of the running export done, 0 to 100
  set_progress = (percent: number) => {
    if (this.running) this.running.progress = percent
  }

  // Runs `task`, which acts through side effects (a download) or returns the text to copy.
  // Errors go to the pane, which shows them; a cancelled task throws its signal's reason,
  // which the pane takes as a cancel.
  async run<Result>(
    label: string,
    task: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const controller = new AbortController()
    this.#controller = controller
    this.running = { label, progress: 0 }
    try {
      return await task(controller.signal)
    } catch (error) {
      throw controller.signal.aborted ? controller.signal.reason : error
    } finally {
      this.running = null
    }
  }
}
