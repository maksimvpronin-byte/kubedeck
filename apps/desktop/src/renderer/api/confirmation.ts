export type OperationConfirmation = {
  generation?: number;
  uid?: string;
  clusterId: string;
  action: string;
  typedName: string;
  namespace?: string;
  resource?: string;
  name?: string;
  commandPreviewHash?: string;
};
