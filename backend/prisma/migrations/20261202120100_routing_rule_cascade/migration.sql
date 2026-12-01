-- DropForeignKey
ALTER TABLE "RoutingRule" DROP CONSTRAINT "RoutingRule_circleId_fkey";

-- DropForeignKey
ALTER TABLE "RoutingRule" DROP CONSTRAINT "RoutingRule_operatorId_fkey";

-- AddForeignKey
ALTER TABLE "RoutingRule" ADD CONSTRAINT "RoutingRule_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "Operator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoutingRule" ADD CONSTRAINT "RoutingRule_circleId_fkey" FOREIGN KEY ("circleId") REFERENCES "Circle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

