import type {
  BrowseNode,
  BrowseNodeClass,
  BrowseRequest,
  BrowseResponse,
} from '../types/hub';

const CONTAINER_NODE_CLASSES = new Set<BrowseNodeClass>([
  'folder',
  'branch',
  'object',
  'area',
]);

const MONITORABLE_TAG_NODE_CLASSES = new Set<BrowseNodeClass>([
  'variable',
  'leaf',
]);

export const MAX_RECURSIVE_MONITOR_TAGS = 500;
export const MAX_RECURSIVE_MONITOR_DEPTH = 6;
export const MAX_EXPORT_NODES = 5000;
export const MAX_EXPORT_DEPTH = 12;
export const MAX_DEEP_SEARCH_FOLDERS = 300;
export const MAX_DEEP_SEARCH_DEPTH = 8;
const MAX_CONTINUATION_PAGES = 50;

export type BrowseFetcher = (request: BrowseRequest) => Promise<BrowseResponse>;

export function isContainerNode(node: BrowseNode): boolean {
  return node.hasChildren || CONTAINER_NODE_CLASSES.has(node.nodeClass);
}

export function isMonitorableTagNode(node: BrowseNode): boolean {
  if (MONITORABLE_TAG_NODE_CLASSES.has(node.nodeClass)) {
    return true;
  }
  if (node.nodeClass === 'other' && !node.hasChildren && Boolean(node.dataType)) {
    return true;
  }
  return false;
}

export async function browseAllDirectChildren(
  fetcher: BrowseFetcher,
  sessionId: string,
  parentNodeId: string | null,
  signal?: AbortSignal,
): Promise<BrowseNode[]> {
  const collected: BrowseNode[] = [];
  let continuationPoint: string | null = null;
  let pages = 0;

  do {
    if (signal?.aborted) {
      break;
    }
    const response = await fetcher({
      sessionId,
      nodeId: parentNodeId,
      maxResults: 200,
      continuationPoint,
    });
    collected.push(...response.nodes);
    continuationPoint = response.continuationPoint ?? null;
    pages += 1;
  } while (continuationPoint && pages < MAX_CONTINUATION_PAGES);

  return collected;
}

export interface RecursiveMonitorTag extends BrowseNode {
  tagPath: string;
}

export interface RecursiveMonitorResult {
  tags: RecursiveMonitorTag[];
  truncated: boolean;
  truncatedReason: 'max_tags' | 'max_depth' | null;
  visitedFolders: number;
}

/**
 * Recursively traverses subfolders using BFS with strict cycle detection (visited Set)
 * and safety caps (maxTags=500, maxDepth=6) to collect monitorable leaf/variable tags.
 */
export async function collectRecursiveMonitorableTags(options: {
  fetcher: BrowseFetcher;
  sessionId: string;
  rootNode: BrowseNode;
  rootPath?: string;
  maxTags?: number;
  maxDepth?: number;
  onProgress?: (progress: { visitedFolders: number; foundTags: number }) => void;
  signal?: AbortSignal;
}): Promise<RecursiveMonitorResult> {
  const {
    fetcher,
    sessionId,
    rootNode,
    rootPath,
    maxTags = MAX_RECURSIVE_MONITOR_TAGS,
    maxDepth = MAX_RECURSIVE_MONITOR_DEPTH,
    onProgress,
    signal,
  } = options;

  const visited = new Set<string>([rootNode.nodeId]);
  const seenTagIds = new Set<string>();
  const tags: RecursiveMonitorTag[] = [];
  let truncated = false;
  let truncatedReason: 'max_tags' | 'max_depth' | null = null;
  let visitedFolders = 0;

  const initialPath =
    rootPath && rootPath.trim().length > 0
      ? rootPath.trim()
      : rootNode.displayName || rootNode.browseName || rootNode.nodeId;

  const queue: { nodeId: string; path: string; depth: number }[] = [
    { nodeId: rootNode.nodeId, path: initialPath, depth: 0 },
  ];

  while (queue.length > 0) {
    if (signal?.aborted) break;
    const current = queue.shift()!;
    visitedFolders += 1;
    onProgress?.({ visitedFolders, foundTags: tags.length });

    const children = await browseAllDirectChildren(
      fetcher,
      sessionId,
      current.nodeId,
      signal,
    );

    for (const child of children) {
      const childLabel =
        child.displayName || child.browseName || child.nodeId;
      const childPath = current.path
        ? `${current.path} / ${childLabel}`
        : childLabel;

      if (isMonitorableTagNode(child) && !seenTagIds.has(child.nodeId)) {
        if (tags.length >= maxTags) {
          truncated = true;
          truncatedReason = 'max_tags';
          return { tags, truncated, truncatedReason, visitedFolders };
        }
        seenTagIds.add(child.nodeId);
        tags.push({ ...child, tagPath: childPath });
      }

      if (isContainerNode(child)) {
        if (visited.has(child.nodeId)) {
          // Cycle detected — skip revisiting this node
          continue;
        }
        if (current.depth + 1 < maxDepth) {
          visited.add(child.nodeId);
          queue.push({
            nodeId: child.nodeId,
            path: childPath,
            depth: current.depth + 1,
          });
        } else {
          truncated = true;
          if (!truncatedReason) {
            truncatedReason = 'max_depth';
          }
        }
      }
    }

    onProgress?.({ visitedFolders, foundTags: tags.length });
  }

  return { tags, truncated, truncatedReason, visitedFolders };
}

export interface ExportedTreeNode {
  path: string;
  parentPath: string;
  nodeId: string;
  displayName: string;
  browseName: string;
  nodeClass: BrowseNodeClass;
  dataType: string | null;
  accessLevel: string | null;
  hasChildren: boolean;
  description: string | null;
}

export interface RecursiveExportResult {
  nodes: ExportedTreeNode[];
  truncated: boolean;
  truncatedReason: 'max_nodes' | 'max_depth' | null;
  visitedFolders: number;
}

function buildDisplayFullPath(parentPath: string, node: BrowseNode): string {
  const label = node.displayName || node.browseName || node.nodeId;
  if (!parentPath) {
    return label;
  }
  const normalizedParent = parentPath
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0)
    .join(' / ');
  return normalizedParent ? `${normalizedParent} / ${label}` : label;
}

function toExportedTreeNode(
  node: BrowseNode,
  parentPath: string,
): ExportedTreeNode {
  return {
    path: buildDisplayFullPath(parentPath, node),
    parentPath,
    nodeId: node.nodeId,
    displayName: node.displayName,
    browseName: node.browseName,
    nodeClass: node.nodeClass,
    dataType: node.dataType,
    accessLevel: node.accessLevel,
    hasChildren: node.hasChildren,
    description: node.description,
  };
}

/**
 * Recursively collects nodes for CSV/JSON export with anti-cycle visited Set
 * and safety caps (maxNodes=5000, maxDepth=12).
 * When rootNode is null, exports from the server's root address space.
 */
export async function collectRecursiveTreeNodes(options: {
  fetcher: BrowseFetcher;
  sessionId: string;
  rootNode: BrowseNode | null;
  rootParentPath?: string;
  maxNodes?: number;
  maxDepth?: number;
  onProgress?: (progress: { visitedFolders: number; collectedNodes: number }) => void;
  signal?: AbortSignal;
}): Promise<RecursiveExportResult> {
  const {
    fetcher,
    sessionId,
    rootNode,
    rootParentPath = '',
    maxNodes = MAX_EXPORT_NODES,
    maxDepth = MAX_EXPORT_DEPTH,
    onProgress,
    signal,
  } = options;

  const visited = new Set<string>();
  const nodes: ExportedTreeNode[] = [];
  let truncated = false;
  let truncatedReason: 'max_nodes' | 'max_depth' | null = null;
  let visitedFolders = 0;

  interface QueueEntry {
    nodeId: string | null;
    pathPrefix: string;
    depth: number;
  }

  const queue: QueueEntry[] = [];

  if (rootNode) {
    visited.add(rootNode.nodeId);
    const normalizedRootParent = rootParentPath.trim();
    nodes.push(toExportedTreeNode(rootNode, normalizedRootParent));
    if (isContainerNode(rootNode)) {
      const rootLabel =
        rootNode.displayName || rootNode.browseName || rootNode.nodeId;
      queue.push({
        nodeId: rootNode.nodeId,
        pathPrefix: normalizedRootParent
          ? `${normalizedRootParent}/${rootLabel}`
          : rootLabel,
        depth: 0,
      });
    }
  } else {
    queue.push({
      nodeId: null,
      pathPrefix: '',
      depth: 0,
    });
  }

  while (queue.length > 0) {
    if (signal?.aborted) break;
    const current = queue.shift()!;
    visitedFolders += 1;
    onProgress?.({ visitedFolders, collectedNodes: nodes.length });

    const children = await browseAllDirectChildren(
      fetcher,
      sessionId,
      current.nodeId,
      signal,
    );

    for (const child of children) {
      if (visited.has(child.nodeId)) {
        // Cycle or already-visited node — skip
        continue;
      }

      if (nodes.length >= maxNodes) {
        truncated = true;
        truncatedReason = 'max_nodes';
        return { nodes, truncated, truncatedReason, visitedFolders };
      }

      visited.add(child.nodeId);
      nodes.push(toExportedTreeNode(child, current.pathPrefix));

      if (isContainerNode(child)) {
        if (current.depth + 1 < maxDepth) {
          const childLabel =
            child.displayName || child.browseName || child.nodeId;
          const nextPath = current.pathPrefix
            ? `${current.pathPrefix}/${childLabel}`
            : childLabel;
          queue.push({
            nodeId: child.nodeId,
            pathPrefix: nextPath,
            depth: current.depth + 1,
          });
        } else {
          truncated = true;
          if (!truncatedReason) {
            truncatedReason = 'max_depth';
          }
        }
      }
    }

    onProgress?.({ visitedFolders, collectedNodes: nodes.length });
  }

  return { nodes, truncated, truncatedReason, visitedFolders };
}
