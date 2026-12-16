// The version every status transport reports. One constant, because `/health`
// and `/api/system-status` are two transports over ONE report and must not
// disagree about what is running.
export const API_VERSION = '0.1.0';
