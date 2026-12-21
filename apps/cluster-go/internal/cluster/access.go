package cluster

import (
	"context"
	"errors"

	auth "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	typed "k8s.io/client-go/kubernetes/typed/authorization/v1"
	"kubedeck/cluster-go/internal/access"
	"kubedeck/cluster-go/internal/podexec"
)

func (c *Client) CanI(owner, ctx context.Context, a auth.ResourceAttributes) (bool, error) {
	resource := a.Resource
	if resource == "ingress" {
		resource = "ingresses"
	} else if _, ok := builtinResources[resource+"s"]; ok {
		resource += "s"
	}
	if built, ok := builtinResources[resource]; ok {
		a.Resource = resource
		a.Group = built.group
		if built.clusterScoped {
			a.Namespace = ""
		}
	} else {
		catalog, _, err := c.getCatalog(owner, ctx)
		if err != nil {
			return false, err
		}
		_, partial := schema.ParseResourceArg(resource)
		gvr, err := catalog.mapper.ResourceFor(partial.WithVersion(""))
		if err != nil {
			return false, err
		}
		a.Group, a.Resource = gvr.Group, gvr.Resource
		if !catalog.resources[gvr].Namespaced {
			a.Namespace = ""
		}
	}
	if a.Namespace == "_cluster" {
		a.Namespace = ""
	}
	cfg := *c.config
	cfg.ContentType = "application/json"
	client, err := typed.NewForConfigAndClient(&cfg, c.http)
	if err != nil {
		return false, err
	}
	return access.CanI(ctx, client, a)
}

var ErrReplacedPod = errors.New("Pod identity changed. Reopen the Pod.")

func (c *Client) selectContainer(ctx context.Context, in *podexec.Request) error {
	if in.UID == "" {
		return ErrReplacedPod
	}
	{
		pod, err := c.core.Pods(in.Namespace).Get(ctx, in.Name, metav1.GetOptions{})
		if err != nil {
			return err
		}
		if string(pod.UID) != in.UID {
			return ErrReplacedPod
		}
		if in.Container != "" {
			return nil
		}
		for _, container := range pod.Spec.Containers {
			if in.Container == "" {
				in.Container = container.Name
			}
			if container.Name == pod.Annotations["kubectl.kubernetes.io/default-container"] {
				in.Container = container.Name
				break
			}
		}
	}
	return nil
}
func (c *Client) Exec(ctx context.Context, in podexec.Request) (podexec.Result, error) {
	if err := c.selectContainer(ctx, &in); err != nil {
		return podexec.Result{}, err
	}
	endpoint := c.core.RESTClient().Post().Namespace(in.Namespace).Resource("pods").Name(in.Name).SubResource("exec").URL()
	return podexec.Run(ctx, c.config, endpoint, in)
}

func (c *Client) Terminal(ctx context.Context, in podexec.Request, term *podexec.Terminal) error {
	if err := c.selectContainer(ctx, &in); err != nil {
		return err
	}
	endpoint := c.core.RESTClient().Post().Namespace(in.Namespace).Resource("pods").Name(in.Name).SubResource("exec").URL()
	q := endpoint.Query()
	for _, arg := range []string{"sh", "-c", in.Command} {
		q.Add("command", arg)
	}
	for _, key := range []string{"stdin", "stdout", "tty"} {
		q.Set(key, "true")
	}
	q.Set("container", in.Container)
	endpoint.RawQuery = q.Encode()
	return term.Run(ctx, c.config, endpoint)
}
