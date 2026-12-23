# diff 对比演示

下面是折叠的 diff 对比块：点击标题条展开，可以看到左（删除）右（新增）两列。

## Git 风格 diff

```diff
--- a/src/payment/RefundService.java
+++ b/src/payment/RefundService.java
@@ -12,9 +12,11 @@ public class RefundService {
   public Result refund(Order order) {
-    BigDecimal amount = order.getTotal();
-    // 直接全额退款
+    BigDecimal amount = order.getRefundable();
+    // 只退可退部分，防止超退
+    if (amount.compareTo(BigDecimal.ZERO) <= 0) {
+      return Result.fail("无可退金额");
+    }
     return gateway.refund(order.getId(), amount);
   }
 }
```

## 手写 diff（无文件头）

```diff
旧的配置写法
+新的配置写法
两种写法并存
```
