// Public test-side interceptor reproducing the documented pre-scheduler OTel await.
import type { WorkflowInterceptorsFactory } from '@temporalio/workflow';
export const interceptors: WorkflowInterceptorsFactory = () => ({
  outbound: [
    {
      async scheduleActivity(input, next) {
        if (input.activityType === 'executeActivityFn') await Promise.resolve();
        return next(input);
      },
    },
  ],
});
