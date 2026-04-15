export interface PortMapping {
  objName: string;
  externalPort: string;
  externalPortEndRange: string;
  internalPort: string;
  internalClient: string;
  enable: string;
  description: string;
  protocol: string;
  via: string;
  remoteHost: string;
}

export interface Session {
  username: string;
  createdAt: number;
}

export interface CgiParam {
  ParamName: string;
  ParamValue: string;
}

export interface CgiObject {
  ObjName: string;
  Param: CgiParam[];
}

export interface CgiResponse {
  Objects: CgiObject[];
}
