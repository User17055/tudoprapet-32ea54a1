import { useSubscription } from "@/contexts/SubscriptionContext";
import { useCustomerPrices } from "@/hooks/useCustomerPrices";
import { useFranchisePrices } from "@/hooks/useFranchisePrices";
import { useSubscriberPrices } from "@/hooks/useSubscriberPrices";

/** true enquanto o preço final deste cliente (carrinho e checkout) ainda pode mudar. */
export function usePricesLoading() {
  const { isSubscribed, loading: subscriptionLoading } = useSubscription();
  const { loading: customerLoading } = useCustomerPrices();
  const { loading: subscriberLoading } = useSubscriberPrices();
  const { isFranchisee, loading: franchiseLoading } = useFranchisePrices();
  return customerLoading || franchiseLoading ||
    (!isFranchisee && (subscriberLoading || (subscriptionLoading && !isSubscribed)));
}
