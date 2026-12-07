"""Load compatible string-only BBEH scoring rules without host imports or I/O."""
import ast
from functools import lru_cache

from . import resources

BUILTINS={"len":len,"str":str,"bool":bool,"float":float,"ValueError":ValueError}
METHODS={"startswith","endswith","split","strip","replace","lower","casefold"}
NODES=set("Module Expr Constant FunctionDef arguments arg Name Load Store If IfExp Return Assign Subscript Slice Compare "
          "Eq NotEq In NotIn And Or BoolOp Call Attribute UnaryOp USub List For Try ExceptHandler Pass JoinedStr "
          "FormattedValue".split())


def load_grader(data):
    tree=ast.parse(data)
    # Official evaluate.py also prints worked examples at module scope. Only load scoring definitions.
    tree.body=[node for node in tree.body if isinstance(node,ast.FunctionDef)]
    helpers={node.name for node in tree.body if isinstance(node,ast.FunctionDef)}
    for node in ast.walk(tree):
        if type(node).__name__ not in NODES:
            raise ValueError("BBEH 评分器超出支持的纯文本运算范围。")
        if isinstance(node,ast.Name) and node.id.startswith("_"):
            raise ValueError("BBEH 评分器名称无效。")
        if isinstance(node,ast.Attribute) and (node.attr not in METHODS or not isinstance(node.ctx,ast.Load)):
            raise ValueError("BBEH 评分器方法无效。")
        if isinstance(node,ast.Call) and not (isinstance(node.func,ast.Attribute) or
                isinstance(node.func,ast.Name) and node.func.id in helpers|BUILTINS.keys()):
            raise ValueError("BBEH 评分器调用无效。")
    scope={"__builtins__":BUILTINS.copy()}
    exec(compile(tree,"<verified BBEH scorer>","exec"),scope)
    return scope["evaluate_correctness"]


@lru_cache(maxsize=8)
def grader(snapshot_id):
    root,manifest=resources.snapshot(snapshot_id)
    return load_grader(resources.verified(root,manifest,resources.GRADER))
