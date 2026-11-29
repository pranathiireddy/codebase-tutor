import * as yaml from 'js-yaml';
import { parse as babelParse } from '@babel/parser';
import type { IngestedFile } from './github.ts';
import type {
  AnalyzedFileMeta,
  EntryPointInfo,
  ExtractedSymbol,
  FileRole,
  FileTreeNode,
  ImportInfo,
} from '../src/types/codebase.ts';

export interface WorkflowJobSpec {
  workflowFile: string;
  workflowName: string;
  triggers: string[];
  jobId: string;
  jobName: string;
  needs: string[];
  runsOn: string;
  steps: { name: string; uses?: string; run?: string }[];
  start_line: number;
  end_line: number;
}

export interface DeploymentUnitSpec {
  sourceFile: string;
  kind: 'container' | 'service' | 'database' | 'proxy' | 'cloud_config';
  name: string;
  imageOrBase?: string;
  ports: string[];
  dependsOn: string[];
  commands: string[];
  start_line: number;
  end_line: number;
}

export interface TraceMatch {
  file_path: string;
  start_line: number;
  end_line: number;
  symbol_id?: string;
  rank: number;
}

export interface AnalysisResult {
  filesMeta: AnalyzedFileMeta[];
  fileContents: Record<string, string>;
  fileTree: FileTreeNode[];
  symbols: ExtractedSymbol[];
  traceIndex?: Record<string, TraceMatch[]>;
  languages: { name: string; files: number; percentage: number }[];
  frameworks: string[];
  packageManagers: string[];
  testFrameworks: string[];
  infrastructureTools: string[];
  entryPoints: EntryPointInfo[];
  workflowJobs: WorkflowJobSpec[];
  deploymentUnits: DeploymentUnitSpec[];
  readmeSummary: string;
  coverageNotes: string[];
}

export function detectLanguage(filePath: string, isBinary: boolean): string {
  if (isBinary) return 'Binary Asset';
  const base = (filePath.split('/').pop() ?? '').toLowerCase();
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'Dockerfile';
  if (base === 'makefile') return 'Makefile';
  if (base === 'jenkinsfile') return 'Groovy';

  const dot = base.lastIndexOf('.');
  if (dot === -1) return 'Plain Text';
  const ext = base.slice(dot);
  const map: Record<string, string> = {
    '.ts': 'TypeScript',
    '.tsx': 'TypeScript',
    '.mts': 'TypeScript',
    '.cts': 'TypeScript',
    '.d.ts': 'TypeScript',
    '.js': 'JavaScript',
    '.jsx': 'JavaScript',
    '.mjs': 'JavaScript',
    '.cjs': 'JavaScript',
    '.py': 'Python',
    '.go': 'Go',
    '.rs': 'Rust',
    '.java': 'Java',
    '.kt': 'Kotlin',
    '.rb': 'Ruby',
    '.php': 'PHP',
    '.cs': 'C#',
    '.cpp': 'C++',
    '.c': 'C',
    '.h': 'C/C++',
    '.sh': 'Shell',
    '.bash': 'Shell',
    '.zsh': 'Shell',
    '.ps1': 'PowerShell',
    '.yml': 'YAML',
    '.yaml': 'YAML',
    '.json': 'JSON',
    '.toml': 'TOML',
    '.md': 'Markdown',
    '.mdx': 'Markdown',
    '.css': 'CSS',
    '.scss': 'CSS',
    '.html': 'HTML',
    '.sql': 'SQL',
    '.svg': 'SVG',
    '.txt': 'Plain Text',
  };
  return map[ext] ?? 'Other';
}

function isTsOrJs(lang: string): boolean {
  return lang === 'TypeScript' || lang === 'JavaScript';
}

function findBraceBlockEnd(lines: string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      const prev = c > 0 ? line[c - 1] : '';
      if (ch === '/' && line[c + 1] === '/' && !inSingle && !inDouble && !inTemplate) break;
      if (ch === "'" && !inDouble && !inTemplate && prev !== '\\') inSingle = !inSingle;
      else if (ch === '"' && !inSingle && !inTemplate && prev !== '\\') inDouble = !inDouble;
      else if (ch === '`' && !inSingle && !inDouble && prev !== '\\') inTemplate = !inTemplate;
      else if (!inSingle && !inDouble && !inTemplate) {
        if (ch === '{') {
          depth++;
          opened = true;
        } else if (ch === '}') {
          depth--;
          if (opened && depth <= 0) {
            return i + 1;
          }
        }
      }
    }
    if (!opened && i > startIdx + 2 && line.trim().endsWith(';')) {
      return i + 1;
    }
  }
  return Math.min(lines.length, startIdx + 15);
}

function extractJsCalls(lines: string[], startIdx: number, endLine: number): string[] {
  const calls = new Set<string>();
  const skip = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'new',
    'function', 'import', 'require', 'console', 'Object', 'Array', 'JSON', 'Math', 'Promise',
  ]);
  for (let i = startIdx + 1; i < Math.min(endLine, lines.length); i++) {
    const matches = lines[i].matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)?)\s*\(/g);
    for (const m of matches) {
      const name = m[1];
      if (!skip.has(name) && !skip.has(name.split('.')[0])) {
        calls.add(name);
        if (name.includes('.')) calls.add(name.split('.').pop()!);
      }
    }
  }
  return Array.from(calls);
}

type AstNode = Record<string, any>;

const AST_CALL_SKIP = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'new',
  'function', 'import', 'require', 'console', 'Object', 'Array', 'JSON', 'Math', 'Promise',
  'String', 'Number', 'Boolean', 'Set', 'Map', 'Date', 'Error',
]);

function walkAst(node: unknown, visit: (n: AstNode) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  const rec = node as AstNode;
  if (typeof rec.type === 'string') visit(rec);
  for (const key of Object.keys(rec)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'comments' || key === 'tokens') {
      continue;
    }
    const val = rec[key];
    if (val && typeof val === 'object') walkAst(val, visit);
  }
}

function getAstMemberName(node: AstNode | undefined | null): string {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'Identifier' || node.type === 'JSXIdentifier') return String(node.name ?? '');
  if (node.type === 'ThisExpression') return 'this';
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const obj = getAstMemberName(node.object);
    const prop = node.property?.type === 'Identifier' ? String(node.property.name ?? '') : '';
    return obj && prop ? `${obj}.${prop}` : prop || obj;
  }
  if (node.type === 'JSXMemberExpression') {
    const obj = getAstMemberName(node.object);
    const prop = node.property?.name ? String(node.property.name) : '';
    return obj && prop ? `${obj}.${prop}` : prop || obj;
  }
  return '';
}

function extractParamName(param: AstNode | undefined | null): string {
  if (!param || typeof param !== 'object') return '';
  if (param.type === 'Identifier') return String(param.name ?? '');
  if (param.type === 'AssignmentPattern') return extractParamName(param.left);
  if (param.type === 'RestElement') return `...${extractParamName(param.argument)}`;
  if (param.type === 'TSParameterProperty') return extractParamName(param.parameter);
  if (param.type === 'ObjectPattern') return '{...}';
  if (param.type === 'ArrayPattern') return '[...]';
  return '';
}

function extractAstCalls(fnNode: AstNode): string[] {
  const calls = new Set<string>();
  const addCallee = (raw: string) => {
    if (!raw) return;
    const root = raw.split('.')[0];
    if (AST_CALL_SKIP.has(raw) || AST_CALL_SKIP.has(root)) return;
    calls.add(raw);
    if (raw.includes('.')) calls.add(raw.split('.').pop()!);
  };
  walkAst(fnNode.body ?? fnNode, (child) => {
    if (child.type === 'CallExpression' || child.type === 'OptionalCallExpression') {
      addCallee(getAstMemberName(child.callee));
    } else if (child.type === 'JSXOpeningElement') {
      const name = getAstMemberName(child.name);
      if (name && /^[A-Z]/.test(name)) addCallee(name);
    }
  });
  return Array.from(calls);
}

function parseTsOrJsFile(
  filePath: string,
  content: string,
  language: string
): {
  imports: ImportInfo[];
  exports: string[];
  symbols: ExtractedSymbol[];
} {
  const imports: ImportInfo[] = [];
  const exports: string[] = [];
  const symbols: ExtractedSymbol[] = [];
  const lower = filePath.toLowerCase();
  const isTs = language === 'TypeScript' || /\.(?:tsx?|mts|cts)$/.test(lower);
  const allowJsx = /\.(?:tsx|jsx|js|mjs|cjs)$/.test(lower) || (!lower.endsWith('.ts') && !lower.endsWith('.mts') && !lower.endsWith('.cts'));
  const plugins: any[] = ['decorators-legacy'];
  if (isTs) plugins.push('typescript');
  if (allowJsx) plugins.push('jsx');

  let ast: AstNode;
  try {
    ast = babelParse(content, {
      sourceType: 'unambiguous',
      errorRecovery: true,
      allowReturnOutsideFunction: true,
      plugins,
    }) as unknown as AstNode;
  } catch {
    return { imports, exports, symbols };
  }

  const lineRange = (node: AstNode): { start: number; end: number } => ({
    start: node.loc?.start?.line ?? 1,
    end: node.loc?.end?.line ?? node.loc?.start?.line ?? 1,
  });

  const recordFunctionSymbol = (
    name: string,
    fnNode: AstNode,
    outerNode: AstNode,
    isExported: boolean
  ) => {
    if (!name) return;
    const params = ((fnNode.params as AstNode[] | undefined) ?? [])
      .map(extractParamName)
      .filter(Boolean);
    const { start, end } = lineRange(outerNode);
    if (isExported) exports.push(name);
    symbols.push({
      id: `fn:${filePath}:${name}:${start}`,
      kind: 'function',
      name,
      file_path: filePath,
      start_line: start,
      end_line: end,
      language,
      signature: `${name}(${params.join(', ')})`,
      parameters: params,
      calls: extractAstCalls(fnNode),
      description: `Function ${name}(${params.join(', ')}) defined in ${filePath}`,
      confidence: 'verified',
    });
  };

  const processStatement = (stmt: AstNode, isExported = false) => {
    if (!stmt || typeof stmt !== 'object') return;
    const { start, end } = lineRange(stmt);

    if (stmt.type === 'ImportDeclaration' && stmt.source?.value) {
      const specifiers = ((stmt.specifiers as AstNode[] | undefined) ?? [])
        .map((s) => s.local?.name ?? s.imported?.name)
        .filter((n): n is string => Boolean(n));
      imports.push({ source: String(stmt.source.value), specifiers, line: start });
      return;
    }

    if (stmt.type === 'ExportNamedDeclaration') {
      const specifiers = ((stmt.specifiers as AstNode[] | undefined) ?? [])
        .map((s) => s.exported?.name ?? s.exported?.value ?? s.local?.name)
        .filter((n): n is string => Boolean(n));
      exports.push(...specifiers);
      if (stmt.source?.value) {
        imports.push({ source: String(stmt.source.value), specifiers, line: start });
      }
      if (stmt.declaration) processStatement(stmt.declaration, true);
      return;
    }

    if (stmt.type === 'ExportAllDeclaration' && stmt.source?.value) {
      imports.push({ source: String(stmt.source.value), specifiers: ['*'], line: start });
      return;
    }

    if (stmt.type === 'ExportDefaultDeclaration' && stmt.declaration) {
      if (stmt.declaration.type === 'Identifier' && stmt.declaration.name) {
        exports.push(String(stmt.declaration.name));
      } else {
        processStatement(stmt.declaration, true);
      }
      return;
    }

    if (stmt.type === 'ClassDeclaration' && stmt.id?.name) {
      const className = String(stmt.id.name);
      if (isExported) exports.push(className);
      const methods: string[] = [];
      const attributes: string[] = [];
      const extendsName = getAstMemberName(stmt.superClass) || undefined;
      const implementsNames = ((stmt.implements as AstNode[] | undefined) ?? [])
        .map((imp) => imp.expression?.name ?? imp.id?.name)
        .filter((n): n is string => Boolean(n));

      for (const member of (stmt.body?.body as AstNode[] | undefined) ?? []) {
        if (
          (member.type === 'ClassMethod' || member.type === 'ClassPrivateMethod') &&
          member.kind !== 'constructor'
        ) {
          const mName = member.key?.name ?? member.key?.id?.name;
          if (!mName) continue;
          const mRange = lineRange(member);
          const params = ((member.params as AstNode[] | undefined) ?? []).map(extractParamName).filter(Boolean);
          methods.push(String(mName));
          symbols.push({
            id: `method:${filePath}:${className}.${mName}:${mRange.start}`,
            kind: 'method',
            name: `${className}.${mName}`,
            parent_class: className,
            file_path: filePath,
            start_line: mRange.start,
            end_line: mRange.end,
            language,
            signature: `${mName}(${params.join(', ')})`,
            parameters: params,
            calls: extractAstCalls(member),
            description: `Method ${mName} on class ${className}`,
            confidence: 'verified',
          });
        } else if (member.type === 'ClassProperty' || member.type === 'PropertyDefinition') {
          const pName = member.key?.name;
          if (pName) attributes.push(String(pName));
        }
      }

      symbols.push({
        id: `class:${filePath}:${className}:${start}`,
        kind: 'class',
        name: className,
        file_path: filePath,
        start_line: start,
        end_line: end,
        language,
        extends_name: extendsName,
        implements_names: implementsNames,
        methods,
        attributes,
        calls: extractAstCalls(stmt.body ?? stmt),
        description: `Class ${className} in ${filePath}`,
        confidence: 'verified',
      });
      return;
    }

    if (stmt.type === 'FunctionDeclaration' && stmt.id?.name) {
      recordFunctionSymbol(String(stmt.id.name), stmt, stmt, isExported);
      return;
    }

    if (stmt.type === 'VariableDeclaration') {
      for (const decl of (stmt.declarations as AstNode[] | undefined) ?? []) {
        const name = decl.id?.name ? String(decl.id.name) : '';
        if (
          name &&
          decl.init &&
          (decl.init.type === 'ArrowFunctionExpression' || decl.init.type === 'FunctionExpression')
        ) {
          recordFunctionSymbol(name, decl.init, stmt, isExported);
        } else if (name && isExported) {
          exports.push(name);
        }
      }
      return;
    }

    if ((stmt.type === 'TSTypeAliasDeclaration' || stmt.type === 'TSInterfaceDeclaration' || stmt.type === 'TSEnumDeclaration') && stmt.id?.name && isExported) {
      exports.push(String(stmt.id.name));
    }
  };

  for (const stmt of (ast.program?.body as AstNode[] | undefined) ?? []) {
    processStatement(stmt, false);
  }

  // Walk entire AST for dynamic imports, CommonJS require/exports, and HTTP route registrations
  const seenRouteIds = new Set<string>();
  walkAst(ast.program, (node) => {
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      const { start, end } = lineRange(node);
      if (node.callee?.type === 'Import' && node.arguments?.[0]?.type === 'StringLiteral') {
        imports.push({ source: String(node.arguments[0].value), specifiers: [], line: start });
      } else if (
        node.callee?.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments?.[0]?.type === 'StringLiteral'
      ) {
        imports.push({ source: String(node.arguments[0].value), specifiers: [], line: start });
      } else if (node.callee?.type === 'MemberExpression') {
        const calleeName = getAstMemberName(node.callee);
        const routeMatch = calleeName.match(/^(?:app|router|server|api)\.(get|post|put|patch|delete)$/i);
        const firstArg = node.arguments?.[0];
        if (routeMatch && firstArg?.type === 'StringLiteral') {
          const method = routeMatch[1].toUpperCase();
          const routePath = String(firstArg.value);
          const id = `route:${filePath}:${method}:${routePath}:${start}`;
          if (!seenRouteIds.has(id)) {
            seenRouteIds.add(id);
            symbols.push({
              id,
              kind: 'api_route',
              name: `${method} ${routePath}`,
              file_path: filePath,
              start_line: start,
              end_line: end,
              language,
              signature: `${method} ${routePath}`,
              calls: extractAstCalls(node),
              description: `HTTP route handler ${method} ${routePath}`,
              confidence: 'verified',
            });
          }
        }
      }
    } else if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression') {
      const leftName = getAstMemberName(node.left);
      if (leftName === 'module.exports' && node.right?.type === 'ObjectExpression') {
        for (const prop of (node.right.properties as AstNode[] | undefined) ?? []) {
          const keyName = prop.key?.name ?? prop.key?.value;
          if (keyName) exports.push(String(keyName));
        }
      } else if (leftName.startsWith('exports.') && leftName.length > 'exports.'.length) {
        exports.push(leftName.slice('exports.'.length));
      }
    }
  });

  return {
    imports,
    exports: Array.from(new Set(exports)),
    symbols,
  };
}

function parsePythonFile(
  filePath: string,
  content: string
): {
  imports: ImportInfo[];
  exports: string[];
  symbols: ExtractedSymbol[];
} {
  const lines = content.split('\n');
  const imports: ImportInfo[] = [];
  const exports: string[] = [];
  const symbols: ExtractedSymbol[] = [];

  const getIndent = (line: string): number => {
    const m = line.match(/^(\s*)/);
    return m ? m[1].length : 0;
  };

  const findBlockEnd = (startIdx: number, baseIndent: number): number => {
    let lastNonEmpty = startIdx;
    for (let i = startIdx + 1; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (getIndent(raw) <= baseIndent) break;
      lastNonEmpty = i;
    }
    return lastNonEmpty + 1;
  };

  const extractCallsFromRange = (startIdx: number, endLine: number): string[] => {
    const calls = new Set<string>();
    const pyKeywords = new Set(['if', 'for', 'while', 'with', 'return', 'print', 'len', 'str', 'int', 'float', 'list', 'dict', 'set', 'range', 'enumerate', 'isinstance', 'super', 'def', 'class']);
    for (let i = startIdx + 1; i < Math.min(endLine, lines.length); i++) {
      const matches = lines[i].matchAll(/\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\s*\(/g);
      for (const m of matches) {
        const name = m[1];
        if (!pyKeywords.has(name)) {
          calls.add(name);
          if (name.includes('.')) calls.add(name.split('.').pop()!);
        }
      }
    }
    return Array.from(calls);
  };

  let currentClass: { name: string; indent: number; methods: string[]; attributes: string[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const indent = getIndent(raw);

    if (currentClass && trimmed && !trimmed.startsWith('#') && indent <= currentClass.indent) {
      currentClass = null;
    }

    // Imports
    const impMatch = trimmed.match(/^import\s+([A-Za-z0-9_.,\s]+)/);
    if (impMatch) {
      for (const mod of impMatch[1].split(',')) {
        const clean = mod.trim().split(/\s+as\s+/)[0]?.trim();
        if (clean) imports.push({ source: clean, specifiers: [], line: i + 1 });
      }
      continue;
    }

    const fromMatch = trimmed.match(/^from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)/);
    if (fromMatch) {
      const specs = fromMatch[2]
        .split(',')
        .map((s) => s.trim().split(/\s+as\s+/)[0]?.trim())
        .filter(Boolean);
      imports.push({ source: fromMatch[1], specifiers: specs, line: i + 1 });
      continue;
    }

    // Class definition
    const classMatch = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)(?:\(([^)]*)\))?\s*:/);
    if (classMatch) {
      const className = classMatch[1];
      const bases = (classMatch[2] ?? '')
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean);
      const endLine = findBlockEnd(i, indent);
      const clsMeta = { name: className, indent, methods: [] as string[], attributes: [] as string[] };
      currentClass = clsMeta;

      // Scan attributes inside class (self.x = ...)
      const attrSet = new Set<string>();
      for (let j = i + 1; j < Math.min(endLine, lines.length); j++) {
        const attrMatch = lines[j].match(/self\.([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (attrMatch) attrSet.add(attrMatch[1]);
      }

      exports.push(className);
      symbols.push({
        id: `class:${filePath}:${className}:${i + 1}`,
        kind: 'class',
        name: className,
        file_path: filePath,
        start_line: i + 1,
        end_line: endLine,
        language: 'Python',
        extends_name: bases[0],
        implements_names: bases.slice(1),
        methods: clsMeta.methods,
        attributes: Array.from(attrSet),
        calls: extractCallsFromRange(i, endLine),
        description: `Python class ${className} in ${filePath}`,
        confidence: 'verified',
      });
      continue;
    }

    // Function / method definition
    const defMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?\s*:/);
    if (defMatch) {
      const fnName = defMatch[1];
      const params = defMatch[2]
        .split(',')
        .map((p) => p.trim().split(':')[0]?.split('=')[0]?.trim())
        .filter((p) => p && p !== 'self' && p !== 'cls');
      const retType = defMatch[3]?.trim();
      const endLine = findBlockEnd(i, indent);
      const calls = extractCallsFromRange(i, endLine);

      // Check previous line for FastAPI/Flask route decorator
      if (i > 0) {
        const prev = lines[i - 1].trim();
        const routeMatch = prev.match(/^@(?:app|router|bp)\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"]/i);
        if (routeMatch) {
          symbols.push({
            id: `route:${filePath}:${routeMatch[1].toUpperCase()}:${routeMatch[2]}:${i}`,
            kind: 'api_route',
            name: `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`,
            file_path: filePath,
            start_line: i,
            end_line: endLine,
            language: 'Python',
            signature: `${routeMatch[1].toUpperCase()} ${routeMatch[2]} -> ${fnName}`,
            calls,
            description: `Python HTTP route ${routeMatch[1].toUpperCase()} ${routeMatch[2]} handled by ${fnName}`,
            confidence: 'verified',
          });
        }
      }

      if (currentClass && indent > currentClass.indent) {
        currentClass.methods.push(fnName);
        symbols.push({
          id: `method:${filePath}:${currentClass.name}.${fnName}:${i + 1}`,
          kind: 'method',
          name: `${currentClass.name}.${fnName}`,
          parent_class: currentClass.name,
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language: 'Python',
          signature: `${fnName}(${params.join(', ')})`,
          parameters: params,
          return_type: retType,
          calls,
          description: `Method ${fnName} on class ${currentClass.name}`,
          confidence: 'verified',
        });
      } else {
        if (!fnName.startsWith('_')) exports.push(fnName);
        symbols.push({
          id: `fn:${filePath}:${fnName}:${i + 1}`,
          kind: 'function',
          name: fnName,
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language: 'Python',
          signature: `${fnName}(${params.join(', ')})`,
          parameters: params,
          return_type: retType,
          calls,
          description: `Python function ${fnName}(${params.join(', ')}) in ${filePath}`,
          confidence: 'verified',
        });
      }
    }
  }

  return { imports, exports: Array.from(new Set(exports)), symbols };
}

function parseShellFunctions(filePath: string, content: string, language: string): ExtractedSymbol[] {
  const lines = content.split('\n');
  const symbols: ExtractedSymbol[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const shMatch = trimmed.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*\(\)\s*\{?/) ||
      trimmed.match(/^function\s+([A-Za-z_][A-Za-z0-9_-]*)\s*\{?/);
    if (shMatch) {
      symbols.push({
        id: `fn:${filePath}:${shMatch[1]}:${i + 1}`,
        kind: 'function',
        name: shMatch[1],
        file_path: filePath,
        start_line: i + 1,
        end_line: Math.min(lines.length, i + 15),
        language,
        signature: `${shMatch[1]}()`,
        calls: [],
        description: `${language} function ${shMatch[1]} in ${filePath}`,
        confidence: 'verified',
      });
    }
  }
  return symbols;
}

function parseBraceLanguageFile(
  filePath: string,
  content: string,
  language: 'Go' | 'Rust' | 'Java' | 'C++' | 'C' | 'C/C++'
): {
  imports: ImportInfo[];
  exports: string[];
  symbols: ExtractedSymbol[];
} {
  const lines = content.split('\n');
  const imports: ImportInfo[] = [];
  const exports: string[] = [];
  const symbols: ExtractedSymbol[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;

    if (language === 'Go') {
      const goImp = trimmed.match(/^import\s+(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"]+)"/);
      if (goImp) {
        imports.push({ source: goImp[1], specifiers: [], line: i + 1 });
        continue;
      }
      const goType = trimmed.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/);
      if (goType) {
        const endLine = findBraceBlockEnd(lines, i);
        if (/^[A-Z]/.test(goType[1])) exports.push(goType[1]);
        symbols.push({
          id: `class:${filePath}:${goType[1]}:${i + 1}`,
          kind: 'class',
          name: goType[1],
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language,
          calls: extractJsCalls(lines, i, endLine),
          description: `Go type ${goType[1]} in ${filePath}`,
          confidence: 'verified',
        });
        continue;
      }
      const goFn = trimmed.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
      if (goFn) {
        const endLine = findBraceBlockEnd(lines, i);
        if (/^[A-Z]/.test(goFn[1])) exports.push(goFn[1]);
        symbols.push({
          id: `fn:${filePath}:${goFn[1]}:${i + 1}`,
          kind: 'function',
          name: goFn[1],
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language,
          signature: `${goFn[1]}(${goFn[2].trim()})`,
          calls: extractJsCalls(lines, i, endLine),
          description: `Go function ${goFn[1]} in ${filePath}`,
          confidence: 'verified',
        });
      }
    } else if (language === 'Rust') {
      const useMatch = trimmed.match(/^(?:pub\s+)?use\s+([^;]+);/);
      if (useMatch) {
        imports.push({ source: useMatch[1].trim(), specifiers: [], line: i + 1 });
        continue;
      }
      const rsType = trimmed.match(/^(?:pub(?:\([^)]+\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (rsType) {
        const endLine = findBraceBlockEnd(lines, i);
        if (trimmed.startsWith('pub')) exports.push(rsType[1]);
        symbols.push({
          id: `class:${filePath}:${rsType[1]}:${i + 1}`,
          kind: 'class',
          name: rsType[1],
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language,
          calls: extractJsCalls(lines, i, endLine),
          description: `Rust type ${rsType[1]} in ${filePath}`,
          confidence: 'verified',
        });
        continue;
      }
      const rsFn = trimmed.match(/^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/);
      if (rsFn) {
        const endLine = findBraceBlockEnd(lines, i);
        if (trimmed.startsWith('pub')) exports.push(rsFn[1]);
        symbols.push({
          id: `fn:${filePath}:${rsFn[1]}:${i + 1}`,
          kind: 'function',
          name: rsFn[1],
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language,
          signature: `${rsFn[1]}(${rsFn[2].trim()})`,
          calls: extractJsCalls(lines, i, endLine),
          description: `Rust function ${rsFn[1]} in ${filePath}`,
          confidence: 'verified',
        });
      }
    } else {
      const incMatch = trimmed.match(/^#include\s+[<"]([^>"]+)[>"]/) || trimmed.match(/^import\s+([^;]+);/);
      if (incMatch) {
        imports.push({ source: incMatch[1].trim(), specifiers: [], line: i + 1 });
        continue;
      }
      const typeMatch = trimmed.match(/^(?:public\s+|private\s+|protected\s+)?(?:abstract\s+|final\s+)?(?:class|interface|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (typeMatch) {
        const endLine = findBraceBlockEnd(lines, i);
        exports.push(typeMatch[1]);
        symbols.push({
          id: `class:${filePath}:${typeMatch[1]}:${i + 1}`,
          kind: 'class',
          name: typeMatch[1],
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language,
          calls: extractJsCalls(lines, i, endLine),
          description: `${language} type ${typeMatch[1]} in ${filePath}`,
          confidence: 'verified',
        });
        continue;
      }
      const fnMatch = trimmed.match(/^(?:public\s+|private\s+|protected\s+|static\s+|inline\s+|virtual\s+)*[A-Za-z_][A-Za-z0-9_<>*&\s[\]]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:const\s*)?\{/);
      if (fnMatch && !['if', 'for', 'while', 'switch', 'catch'].includes(fnMatch[1])) {
        const endLine = findBraceBlockEnd(lines, i);
        symbols.push({
          id: `fn:${filePath}:${fnMatch[1]}:${i + 1}`,
          kind: 'function',
          name: fnMatch[1],
          file_path: filePath,
          start_line: i + 1,
          end_line: endLine,
          language,
          signature: `${fnMatch[1]}(${fnMatch[2].trim()})`,
          calls: extractJsCalls(lines, i, endLine),
          description: `${language} function ${fnMatch[1]} in ${filePath}`,
          confidence: 'verified',
        });
      }
    }
  }

  return { imports, exports: Array.from(new Set(exports)), symbols };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseWorkflowYaml(filePath: string, content: string): WorkflowJobSpec[] {
  const jobs: WorkflowJobSpec[] = [];
  try {
    const parsed = yaml.load(content) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return jobs;

    const workflowName = typeof parsed.name === 'string' ? parsed.name : filePath.split('/').pop() ?? filePath;
    const rawOn = parsed.on;
    const triggers: string[] = [];
    if (typeof rawOn === 'string') triggers.push(rawOn);
    else if (Array.isArray(rawOn)) triggers.push(...rawOn.map(String));
    else if (rawOn && typeof rawOn === 'object') triggers.push(...Object.keys(rawOn));

    const rawJobs = parsed.jobs as Record<string, Record<string, unknown>> | undefined;
    if (!rawJobs || typeof rawJobs !== 'object') return jobs;

    const lines = content.split('\n');
    for (const [jobId, jobObj] of Object.entries(rawJobs)) {
      if (!jobObj || typeof jobObj !== 'object') continue;
      const lineIdx = lines.findIndex((l) => new RegExp(`^\\s*${escapeRegExp(jobId)}\\s*:`).test(l));
      const startLine = lineIdx >= 0 ? lineIdx + 1 : 1;

      const needsRaw = jobObj.needs;
      const needs = Array.isArray(needsRaw) ? needsRaw.map(String) : typeof needsRaw === 'string' ? [needsRaw] : [];
      const rawSteps = Array.isArray(jobObj.steps) ? (jobObj.steps as Record<string, unknown>[]) : [];
      const steps = rawSteps.map((s) => ({
        name: typeof s.name === 'string' ? s.name : typeof s.uses === 'string' ? s.uses : 'Run command',
        uses: typeof s.uses === 'string' ? s.uses : undefined,
        run: typeof s.run === 'string' ? s.run.trim() : undefined,
      }));

      jobs.push({
        workflowFile: filePath,
        workflowName,
        triggers,
        jobId,
        jobName: typeof jobObj.name === 'string' ? jobObj.name : jobId,
        needs,
        runsOn: typeof jobObj['runs-on'] === 'string' ? jobObj['runs-on'] : 'ubuntu-latest',
        steps,
        start_line: startLine,
        end_line: Math.min(lines.length, startLine + Math.max(steps.length * 3, 6)),
      });
    }
  } catch {
    // Ignore malformed YAML safely
  }
  return jobs;
}

function parseDeploymentFiles(filePath: string, content: string): DeploymentUnitSpec[] {
  const units: DeploymentUnitSpec[] = [];
  const lower = filePath.toLowerCase();
  const lines = content.split('\n');

  if (lower.endsWith('dockerfile') || lower.includes('/dockerfile')) {
    let baseImage = '';
    const ports: string[] = [];
    const commands: string[] = [];
    for (const line of lines) {
      const t = line.trim();
      if (t.toUpperCase().startsWith('FROM ')) baseImage = t.slice(5).trim();
      if (t.toUpperCase().startsWith('EXPOSE ')) ports.push(t.slice(7).trim());
      if (t.toUpperCase().startsWith('CMD ') || t.toUpperCase().startsWith('ENTRYPOINT ')) {
        commands.push(t);
      }
    }
    units.push({
      sourceFile: filePath,
      kind: 'container',
      name: `Docker Container (${filePath})`,
      imageOrBase: baseImage || undefined,
      ports,
      dependsOn: [],
      commands,
      start_line: 1,
      end_line: lines.length,
    });
  } else if (/docker-compose.*\.ya?ml$/i.test(lower) || /compose\.ya?ml$/i.test(lower)) {
    try {
      const parsed = yaml.load(content) as Record<string, unknown> | null;
      const services = (parsed?.services ?? {}) as Record<string, Record<string, unknown>>;
      for (const [svcName, svc] of Object.entries(services)) {
        if (!svc || typeof svc !== 'object') continue;
        const lineIdx = lines.findIndex((l) => new RegExp(`^\\s*${escapeRegExp(svcName)}\\s*:`).test(l));
        const img = typeof svc.image === 'string' ? svc.image : typeof svc.build === 'string' ? `build:${svc.build}` : undefined;
        const isDb = /postgres|mysql|mongo|redis|sqlite|mariadb|db/i.test(`${svcName} ${img ?? ''}`);
        const isProxy = /nginx|traefik|caddy|haproxy|proxy/i.test(`${svcName} ${img ?? ''}`);
        const deps = Array.isArray(svc.depends_on)
          ? svc.depends_on.map(String)
          : svc.depends_on && typeof svc.depends_on === 'object'
            ? Object.keys(svc.depends_on)
            : [];
        const ports = Array.isArray(svc.ports) ? svc.ports.map(String) : [];

        units.push({
          sourceFile: filePath,
          kind: isDb ? 'database' : isProxy ? 'proxy' : 'service',
          name: svcName,
          imageOrBase: img,
          ports,
          dependsOn: deps,
          commands: typeof svc.command === 'string' ? [svc.command] : [],
          start_line: lineIdx >= 0 ? lineIdx + 1 : 1,
          end_line: Math.min(lines.length, (lineIdx >= 0 ? lineIdx + 1 : 1) + 10),
        });
      }
    } catch {
      // ignore malformed yaml
    }
  }
  return units;
}

interface TsAliasConfig {
  baseUrl?: string;
  paths: { prefix: string; suffix: string; targets: string[] }[];
}

function parseTsConfigAliases(fileMap: Map<string, IngestedFile>): TsAliasConfig {
  const raw = fileMap.get('tsconfig.json')?.content ?? fileMap.get('jsconfig.json')?.content;
  if (!raw) return { paths: [] };
  try {
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
      .replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(stripped) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    const baseUrl = parsed.compilerOptions?.baseUrl?.replace(/^\.\//, '').replace(/\/+$/, '');
    const paths: TsAliasConfig['paths'] = [];
    for (const [pattern, targets] of Object.entries(parsed.compilerOptions?.paths ?? {})) {
      if (!Array.isArray(targets)) continue;
      const starIdx = pattern.indexOf('*');
      const prefix = starIdx >= 0 ? pattern.slice(0, starIdx) : pattern;
      const suffix = starIdx >= 0 ? pattern.slice(starIdx + 1) : '';
      paths.push({
        prefix,
        suffix,
        targets: targets.map((t) => String(t).replace(/^\.\//, '')),
      });
    }
    return { baseUrl, paths };
  } catch {
    return { paths: [] };
  }
}

function resolveCandidateBase(base: string, allPaths: Set<string>): string | undefined {
  const cleanBase = base.replace(/^\.\//, '').replace(/\/+$/, '');
  const candidates = [
    cleanBase,
    `${cleanBase}.ts`,
    `${cleanBase}.tsx`,
    `${cleanBase}.mts`,
    `${cleanBase}.cts`,
    `${cleanBase}.js`,
    `${cleanBase}.jsx`,
    `${cleanBase}.mjs`,
    `${cleanBase}.cjs`,
    `${cleanBase}.py`,
    `${cleanBase}.go`,
    `${cleanBase}.rs`,
    `${cleanBase}/index.ts`,
    `${cleanBase}/index.tsx`,
    `${cleanBase}/index.js`,
    `${cleanBase}/__init__.py`,
  ];
  for (const c of candidates) {
    if (allPaths.has(c)) return c;
  }
  return undefined;
}

function resolveImportPath(
  fromFile: string,
  specifier: string,
  allPaths: Set<string>,
  aliasConfig?: TsAliasConfig
): string | undefined {
  if (specifier.startsWith('.')) {
    const dirParts = fromFile.split('/').slice(0, -1);
    const specParts = specifier.split('/');
    const combined = [...dirParts];
    for (const part of specParts) {
      if (part === '.' || part === '') continue;
      if (part === '..') combined.pop();
      else combined.push(part);
    }
    return resolveCandidateBase(combined.join('/'), allPaths);
  }

  if (!aliasConfig) return undefined;
  const basePrefix = aliasConfig.baseUrl && aliasConfig.baseUrl !== '.' ? `${aliasConfig.baseUrl}/` : '';

  for (const rule of aliasConfig.paths) {
    if (
      specifier.startsWith(rule.prefix) &&
      specifier.endsWith(rule.suffix) &&
      specifier.length >= rule.prefix.length + rule.suffix.length
    ) {
      const wildcard = specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length);
      for (const target of rule.targets) {
        const substituted = target.includes('*') ? target.replace('*', wildcard) : target;
        const resolved = resolveCandidateBase(`${basePrefix}${substituted}`, allPaths);
        if (resolved) return resolved;
      }
    }
  }

  if (aliasConfig.baseUrl) {
    return resolveCandidateBase(`${basePrefix}${specifier}`, allPaths);
  }
  return undefined;
}

function classifyFileRole(
  filePath: string,
  content: string,
  language: string,
  symbols: ExtractedSymbol[],
  entryPointPaths: Set<string>,
  isBinary: boolean
): FileRole {
  if (isBinary) return 'asset';
  if (entryPointPaths.has(filePath)) return 'entry_point';

  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() ?? '';

  if (lower.includes('.github/workflows/') || base === 'dockerfile' || base.includes('docker-compose') || lower.endsWith('.tf')) {
    return 'infrastructure';
  }
  if (/\.(test|spec)\.[jt]sx?$/.test(lower) || lower.startsWith('tests/') || lower.includes('/tests/') || base.startsWith('test_') || base.endsWith('_test.py')) {
    return 'tests';
  }
  if (language === 'Markdown' || base === 'license' || lower.startsWith('docs/') || lower.startsWith('examples/') || lower.startsWith('i18n/')) {
    return 'documentation';
  }
  if (symbols.some((s) => s.kind === 'api_route')) {
    return 'api_route';
  }
  if (lower.includes('plugin') || lower.includes('skills/') || lower.includes('.claude') || lower.includes('.cursor') || lower.includes('.opencode') || lower.includes('.agents') || lower.includes('commands/') || lower.includes('hooks/')) {
    if (language === 'JSON' || language === 'YAML' || language === 'Markdown' || base.endsWith('.toml')) {
      return 'plugin_or_skill';
    }
    if (language === 'Shell' || language === 'PowerShell') {
      return 'script';
    }
  }
  if (lower.startsWith('scripts/') || language === 'Shell' || language === 'PowerShell') {
    return 'script';
  }
  if (language === 'JSON' || language === 'YAML' || language === 'TOML' || base.startsWith('.env') || base === '.gitignore' || base.endsWith('.config.js') || base.endsWith('.config.ts')) {
    return 'config';
  }
  if (lower.includes('model') || lower.includes('schema') || lower.includes('types')) {
    return 'model';
  }
  if (lower.includes('db') || lower.includes('database') || lower.includes('prisma') || lower.includes('drizzle') || language === 'SQL') {
    return 'database';
  }
  if (filePath.endsWith('.tsx') || filePath.endsWith('.jsx') || content.includes('from \'react\'') || content.includes('from "react"')) {
    return lower.includes('component') ? 'component' : 'frontend';
  }
  if (lower.includes('service') || lower.includes('client') || lower.includes('runtime') || lower.includes('adapter')) {
    return 'service';
  }
  if (content.includes('express') || content.includes('FastAPI') || content.includes('Flask') || content.includes('http.createServer')) {
    return 'backend';
  }
  if (isTsOrJs(language) || language === 'Python' || language === 'Go' || language === 'Rust') {
    return 'service';
  }
  return 'other';
}

function summarizeFile(filePath: string, role: FileRole, language: string, symbols: ExtractedSymbol[], content: string): string {
  const fnCount = symbols.filter((s) => s.kind === 'function').length;
  const clsCount = symbols.filter((s) => s.kind === 'class').length;
  const routeCount = symbols.filter((s) => s.kind === 'api_route').length;

  if (language === 'Markdown') {
    const heading = content.split('\n').find((l) => l.trim().startsWith('#'));
    if (heading) return `Documentation: ${heading.replace(/^#+\s*/, '').trim()}`;
  }
  if (filePath === 'package.json') {
    return 'Node.js package manifest defining scripts, entry points, and dependencies.';
  }
  if (routeCount > 0) {
    return `${language} module defining ${routeCount} API route handler(s) and ${fnCount} function(s).`;
  }
  if (clsCount > 0 || fnCount > 0) {
    const parts: string[] = [];
    if (clsCount > 0) parts.push(`${clsCount} class${clsCount > 1 ? 'es' : ''}`);
    if (fnCount > 0) parts.push(`${fnCount} function${fnCount > 1 ? 's' : ''}`);
    return `${language} ${role.replace(/_/g, ' ')} module exporting/defining ${parts.join(' and ')}.`;
  }
  return `${language} ${role.replace(/_/g, ' ')} file.`;
}

function buildFileTree(filesMeta: AnalyzedFileMeta[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];

  for (const file of filesMeta) {
    const parts = file.path.split('/');
    let currentLevel = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const currentPath = parts.slice(0, i + 1).join('/');

      if (isLast) {
        currentLevel.push({
          path: file.path,
          name: part,
          type: 'blob',
          size: file.size,
          language: file.language,
          role: file.role,
          summary: file.summary,
          isEntryPoint: file.isEntryPoint,
          entryPointReason: file.entryPointReason,
          symbolCount: file.symbolIds.length,
        });
      } else {
        let dir = currentLevel.find((n) => n.type === 'tree' && n.name === part);
        if (!dir) {
          dir = {
            path: currentPath,
            name: part,
            type: 'tree',
            children: [],
          };
          currentLevel.push(dir);
        }
        currentLevel = dir.children!;
      }
    }
  }

  const sortTree = (nodes: FileTreeNode[]): void => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'tree' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children) sortTree(n.children);
    }
  };
  sortTree(root);
  return root;
}

export function analyzeRepositoryFiles(
  files: IngestedFile[],
  repoName: string,
  githubDescription: string,
  truncatedByLimit: boolean
): AnalysisResult {
  const allPathSet = new Set(files.map((f) => f.path));
  const fileMap = new Map(files.map((f) => [f.path, f]));
  const aliasConfig = parseTsConfigAliases(fileMap);

  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  const testFrameworks = new Set<string>();
  const infrastructureTools = new Set<string>();
  const entryPointMap = new Map<string, EntryPointInfo>();

  // 1. Inspect package.json if present
  const pkgFile = fileMap.get('package.json');
  if (pkgFile && !pkgFile.isBinary) {
    packageManagers.add('npm / Node.js');
    try {
      const pkg = JSON.parse(pkgFile.content) as {
        main?: string;
        module?: string;
        bin?: string | Record<string, string>;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (allDeps.react) frameworks.add('React');
      if (allDeps.next) frameworks.add('Next.js');
      if (allDeps.express) frameworks.add('Express');
      if (allDeps.fastify) frameworks.add('Fastify');
      if (allDeps.vite) frameworks.add('Vite');
      if (allDeps.vue) frameworks.add('Vue');
      if (allDeps.vitest) testFrameworks.add('Vitest');
      if (allDeps.jest) testFrameworks.add('Jest');
      if (allDeps.mocha) testFrameworks.add('Mocha');
      if (allDeps.promptfoo) testFrameworks.add('Promptfoo');

      const normalizeRel = (p: string) => p.replace(/^\.\//, '');
      if (pkg.main && allPathSet.has(normalizeRel(pkg.main))) {
        const p = normalizeRel(pkg.main);
        entryPointMap.set(p, {
          file_path: p,
          reason: `Declared as "main" entry point in package.json`,
          confidence: 'verified',
          role: 'entry_point',
        });
      }
      if (typeof pkg.bin === 'string' && allPathSet.has(normalizeRel(pkg.bin))) {
        const p = normalizeRel(pkg.bin);
        entryPointMap.set(p, {
          file_path: p,
          reason: `Declared as CLI "bin" executable in package.json`,
          confidence: 'verified',
          role: 'entry_point',
        });
      } else if (pkg.bin && typeof pkg.bin === 'object') {
        for (const [cmd, target] of Object.entries(pkg.bin)) {
          const p = normalizeRel(target);
          if (allPathSet.has(p)) {
            entryPointMap.set(p, {
              file_path: p,
              reason: `Declared as CLI binary "${cmd}" in package.json`,
              confidence: 'verified',
              role: 'entry_point',
            });
          }
        }
      }
      if (pkg.scripts) {
        if (pkg.scripts.test && pkg.scripts.test.includes('node --test')) {
          testFrameworks.add('Node.js built-in test runner');
        }
        for (const [scriptName, cmd] of Object.entries(pkg.scripts)) {
          if (scriptName === 'start' || scriptName === 'dev') {
            const match = cmd.match(/(?:node|tsx|ts-node|vite)\s+([A-Za-z0-9_./-]+\.[jt]sx?)/);
            if (match && allPathSet.has(normalizeRel(match[1]))) {
              const p = normalizeRel(match[1]);
              entryPointMap.set(p, {
                file_path: p,
                reason: `Executed by package.json "${scriptName}" script (${cmd})`,
                confidence: 'verified',
                role: 'entry_point',
              });
            }
          }
        }
      }
    } catch {
      // ignore invalid package.json
    }
  }

  // 2. Inspect Python manifests
  const reqFile = fileMap.get('requirements.txt');
  const pyprojectFile = fileMap.get('pyproject.toml');
  if (reqFile || pyprojectFile) {
    packageManagers.add(pyprojectFile ? 'Python (pyproject.toml)' : 'pip (requirements.txt)');
    const pyText = `${reqFile?.content ?? ''}\n${pyprojectFile?.content ?? ''}`.toLowerCase();
    if (pyText.includes('fastapi')) frameworks.add('FastAPI');
    if (pyText.includes('flask')) frameworks.add('Flask');
    if (pyText.includes('django')) frameworks.add('Django');
    if (pyText.includes('pytest')) testFrameworks.add('pytest');
  }

  // 3. Inspect plugin/hook manifests (important for agent/CLI repos like Ponytail)
  for (const f of files) {
    if (f.isBinary) continue;
    const base = f.path.split('/').pop() ?? '';
    if (base === 'plugin.json' || base === 'gemini-extension.json' || base.endsWith('-hooks.json')) {
      frameworks.add('Agent Plugin / Hook Architecture');
      try {
        const parsed = JSON.parse(f.content) as Record<string, unknown>;
        const jsonStr = JSON.stringify(parsed);
        // Extract referenced script paths inside hook/plugin manifests
        const scriptRefs = jsonStr.matchAll(/([A-Za-z0-9_./-]+\.(?:js|ts|py|sh|ps1))/g);
        for (const m of scriptRefs) {
          const candidate = m[1].replace(/^\.\//, '');
          if (allPathSet.has(candidate) && !entryPointMap.has(candidate)) {
            entryPointMap.set(candidate, {
              file_path: candidate,
              reason: `Invoked by manifest ${f.path}`,
              confidence: 'verified',
              role: 'entry_point',
            });
          }
        }
      } catch {
        // ignore invalid json
      }
    }
  }

  // 4. Parse all text files for symbols, imports, workflows, deployment, and additional entry points
  const allSymbols: ExtractedSymbol[] = [];
  const workflowJobs: WorkflowJobSpec[] = [];
  const deploymentUnits: DeploymentUnitSpec[] = [];
  const parsedImportsByFile = new Map<string, ImportInfo[]>();
  const parsedExportsByFile = new Map<string, string[]>();
  const symbolsByFile = new Map<string, ExtractedSymbol[]>();
  const langCounts = new Map<string, number>();
  let totalCodeFiles = 0;

  for (const f of files) {
    const lang = detectLanguage(f.path, f.isBinary);
    if (!f.isBinary && lang !== 'Plain Text' && lang !== 'Other') {
      langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);
      totalCodeFiles++;
    }

    if (f.isBinary) {
      symbolsByFile.set(f.path, []);
      continue;
    }

    if (f.path.includes('.github/workflows/') && (f.path.endsWith('.yml') || f.path.endsWith('.yaml'))) {
      infrastructureTools.add('GitHub Actions');
      workflowJobs.push(...parseWorkflowYaml(f.path, f.content));
    }
    if (f.path.toLowerCase().includes('dockerfile') || /compose.*\.ya?ml$/i.test(f.path)) {
      infrastructureTools.add('Docker');
      deploymentUnits.push(...parseDeploymentFiles(f.path, f.content));
    }

    let imports: ImportInfo[] = [];
    let exports: string[] = [];
    let fileSymbols: ExtractedSymbol[] = [];

    if (isTsOrJs(lang)) {
      const parsed = parseTsOrJsFile(f.path, f.content, lang);
      imports = parsed.imports.map((imp) => ({
        ...imp,
        resolvedPath: resolveImportPath(f.path, imp.source, allPathSet, aliasConfig),
      }));
      exports = parsed.exports;
      fileSymbols = parsed.symbols;

      // Detect server/CLI entry points (excluding test files)
      const isTestPath = /\.(test|spec)\.[jt]sx?$/i.test(f.path) || f.path.startsWith('tests/') || f.path.includes('/tests/');
      if (!isTestPath && f.content.includes('.listen(') && !entryPointMap.has(f.path)) {
        entryPointMap.set(f.path, {
          file_path: f.path,
          reason: 'Initializes an HTTP/network listener via .listen()',
          confidence: 'verified',
          role: 'entry_point',
        });
      } else if (!isTestPath && f.content.startsWith('#!/usr/bin/env') && !entryPointMap.has(f.path)) {
        entryPointMap.set(f.path, {
          file_path: f.path,
          reason: 'Executable CLI script with #!/usr/bin/env shebang',
          confidence: 'verified',
          role: 'entry_point',
        });
      }
    } else if (lang === 'Python') {
      const parsed = parsePythonFile(f.path, f.content);
      imports = parsed.imports.map((imp) => {
        const relCandidate = imp.source.replace(/\./g, '/') + '.py';
        return {
          ...imp,
          resolvedPath: allPathSet.has(relCandidate) ? relCandidate : undefined,
        };
      });
      exports = parsed.exports;
      fileSymbols = parsed.symbols;

      if (f.content.includes('if __name__ == "__main__"') || f.content.includes("if __name__ == '__main__'")) {
        entryPointMap.set(f.path, {
          file_path: f.path,
          reason: 'Contains Python __main__ execution guard',
          confidence: 'verified',
          role: 'entry_point',
        });
      }
    } else if (lang === 'Go' || lang === 'Rust' || lang === 'Java' || lang === 'C++' || lang === 'C' || lang === 'C/C++') {
      const parsed = parseBraceLanguageFile(f.path, f.content, lang);
      imports = parsed.imports.map((imp) => ({
        ...imp,
        resolvedPath: resolveImportPath(f.path, imp.source, allPathSet, aliasConfig),
      }));
      exports = parsed.exports;
      fileSymbols = parsed.symbols;
    } else if (lang === 'Shell' || lang === 'PowerShell') {
      fileSymbols = parseShellFunctions(f.path, f.content, lang);
    }

    parsedImportsByFile.set(f.path, imports);
    parsedExportsByFile.set(f.path, exports);
    symbolsByFile.set(f.path, fileSymbols);
    allSymbols.push(...fileSymbols);
  }

  // Fallback entry point check for index/main files if none detected yet
  if (entryPointMap.size === 0) {
    for (const candidate of ['src/main.tsx', 'src/main.ts', 'src/index.ts', 'src/index.js', 'main.py', 'app.py', 'index.js', 'index.ts', 'README.md']) {
      if (allPathSet.has(candidate)) {
        entryPointMap.set(candidate, {
          file_path: candidate,
          reason: candidate === 'README.md' ? 'Primary repository documentation entry point' : `Conventional root entry point (${candidate})`,
          confidence: 'inferred',
          role: 'entry_point',
        });
        break;
      }
    }
  }

  const entryPointSet = new Set(entryPointMap.keys());
  const filesMeta: AnalyzedFileMeta[] = [];
  const fileContents: Record<string, string> = {};

  for (const f of files) {
    const lang = detectLanguage(f.path, f.isBinary);
    const fileSymbols = symbolsByFile.get(f.path) ?? [];
    const role = classifyFileRole(f.path, f.content, lang, fileSymbols, entryPointSet, f.isBinary);
    const ep = entryPointMap.get(f.path);

    if (!f.isBinary) {
      fileContents[f.path] = f.content;
    }

    filesMeta.push({
      path: f.path,
      name: f.path.split('/').pop() ?? f.path,
      size: f.size,
      language: lang,
      role,
      summary: summarizeFile(f.path, role, lang, fileSymbols, f.content),
      lineCount: f.isBinary ? 0 : f.content.split('\n').length,
      isEntryPoint: Boolean(ep),
      entryPointReason: ep?.reason,
      imports: parsedImportsByFile.get(f.path) ?? [],
      exports: parsedExportsByFile.get(f.path) ?? [],
      symbolIds: fileSymbols.map((s) => s.id),
    });
  }

  // Extract concise README summary strictly from README.md
  const readmeFile = fileMap.get('README.md') ?? fileMap.get('readme.md');
  let readmeSummary = githubDescription || `${repoName} repository`;
  if (readmeFile && !readmeFile.isBinary) {
    const paragraphs = readmeFile.content
      .split(/\n\s*\n/)
      .map((p) => p.replace(/[#>*`[\]]/g, '').trim())
      .filter((p) => p.length > 40 && !p.startsWith('!') && !p.startsWith('<'));
    if (paragraphs[0]) {
      readmeSummary = githubDescription
        ? `${githubDescription} ${paragraphs[0].slice(0, 260)}`
        : paragraphs[0].slice(0, 320);
    }
  }

  const languages = Array.from(langCounts.entries())
    .map(([name, count]) => ({
      name,
      files: count,
      percentage: totalCodeFiles > 0 ? Math.round((count / totalCodeFiles) * 100) : 0,
    }))
    .sort((a, b) => b.files - a.files)
    .slice(0, 8);

  const coverageNotes: string[] = [
    `Analyzed ${files.filter((f) => !f.isBinary).length} text/source files using static AST and structured config parsers (no imported code was executed).`,
  ];
  if (truncatedByLimit) {
    coverageNotes.push('Repository exceeded the 2,500-file ingestion cap; remaining files were omitted.');
  }
  const binaryCount = files.filter((f) => f.isBinary).length;
  if (binaryCount > 0) {
    coverageNotes.push(`Skipped ${binaryCount} binary/image/compiled asset file(s) from symbol extraction.`);
  }
  if (workflowJobs.length === 0) {
    coverageNotes.push('No CI/CD workflow files (.github/workflows/*.yml) were found in this repository.');
  }
  if (deploymentUnits.length === 0) {
    coverageNotes.push('No Dockerfile or Docker Compose manifests were found in this repository.');
  }

  const filesMetaList = filesMeta;
  const traceIndex = buildTraceIndex(filesMetaList, fileContents, allSymbols);

  return {
    filesMeta: filesMetaList,
    fileContents,
    fileTree: buildFileTree(filesMetaList),
    symbols: allSymbols,
    traceIndex,
    languages,
    frameworks: Array.from(frameworks),
    packageManagers: Array.from(packageManagers),
    testFrameworks: Array.from(testFrameworks),
    infrastructureTools: Array.from(infrastructureTools),
    entryPoints: Array.from(entryPointMap.values()),
    workflowJobs,
    deploymentUnits,
    readmeSummary,
    coverageNotes,
  };
}

export function buildTraceIndex(
  filesMeta: AnalyzedFileMeta[],
  fileContents: Record<string, string>,
  symbols: ExtractedSymbol[]
): Record<string, TraceMatch[]> {
  const index = new Map<string, TraceMatch[]>();
  const addEntry = (rawKey: string, entry: TraceMatch) => {
    const key = rawKey.trim().toLowerCase();
    if (key.length < 2) return;
    let bucket = index.get(key);
    if (!bucket) {
      bucket = [];
      index.set(key, bucket);
    }
    const duplicate = bucket.some(
      (b) => b.file_path === entry.file_path && b.start_line === entry.start_line
    );
    if (!duplicate && bucket.length < 16) {
      bucket.push(entry);
    }
  };

  for (const sym of symbols) {
    const entry: TraceMatch = {
      file_path: sym.file_path,
      start_line: sym.start_line,
      end_line: sym.end_line,
      symbol_id: sym.id,
      rank: 1,
    };
    addEntry(sym.name, entry);
    if (sym.name.includes('.')) {
      addEntry(sym.name.split('.').pop()!, entry);
    }
  }

  const declRe = /\b(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|const|let|var|type|interface|class|enum|def|func|struct|fn|app\.(?:get|post|put|delete))\s+([A-Za-z_$][A-Za-z0-9_$-]{1,})/;
  const isImportLine = (line: string) => /^\s*(?:import|from|require\s*\()/.test(line);

  for (const meta of filesMeta) {
    if (meta.role === 'asset') continue;
    const stem = meta.name.replace(/\.[^.]+$/, '');
    if (stem.length >= 2) {
      addEntry(stem, {
        file_path: meta.path,
        start_line: 1,
        end_line: Math.min(30, meta.lineCount || 30),
        rank: 4,
      });
    }

    const text = fileContents[meta.path];
    if (!text) continue;
    const lines = text.split('\n');
    const seenInFile = new Set<string>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const declMatch = line.match(declRe);
      if (declMatch?.[1]) {
        const key = declMatch[1].toLowerCase();
        seenInFile.add(key);
        addEntry(key, {
          file_path: meta.path,
          start_line: i + 1,
          end_line: Math.min(lines.length, i + 15),
          rank: 2,
        });
      }
      const importLine = isImportLine(line);
      const idMatches = line.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{2,})\b/g);
      for (const m of idMatches) {
        const key = m[1].toLowerCase();
        if (seenInFile.has(key)) continue;
        seenInFile.add(key);
        addEntry(key, {
          file_path: meta.path,
          start_line: i + 1,
          end_line: i + 1,
          rank: importLine ? 5 : 3,
        });
      }
    }
  }

  const out: Record<string, TraceMatch[]> = Object.create(null);
  for (const [key, list] of index.entries()) {
    list.sort((a, b) => a.rank - b.rank || a.start_line - b.start_line);
    out[key] = list;
  }
  return out;
}
